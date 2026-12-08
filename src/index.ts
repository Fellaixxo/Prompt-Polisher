import { CONFIG } from './config';
import { RateLimiter, checkFreeTrialEligibility, recordFreeUsage, updateTrialEmail } from './auth/rateLimiter';
import { getClientIP, validateUserAgent } from './auth/fingerprint';
import { polishPrompt } from './polish/polisher';
import { validatePrompt } from './polish/sanitizer';
import { verifyGumroadLicense } from './auth/gumroad';
import { sendTrialReminder } from './emails/resend';
import { Env, PolishRequest } from './types';
import { COMMIT_SHA } from './version';

declare const __COMMIT_SHA__: string;

const rateLimiter = new RateLimiter();

const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'sha256-uAhqGaamCWGps5HiFtmBInJFO1odpb4IuORK+T7sbPg=' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; worker-src blob: https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
};
const JSON_HEADERS = { ...SECURITY_HEADERS, 'Content-Type': 'application/json' };
const WEBHOOK_PATH = '/api/v1/webhook/gumroad';

async function verifyTurnstile(token: string, ip: string, secret: string): Promise<boolean> {
  if (!secret || !token) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, remoteip: ip })
    });
    const data: any = await res.json();
    return data.success === true;
  } catch (e) { console.error('Turnstile error:', e); return false; }
}

export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === '7 * * * *') await runReconciliation(env, ctx);
    else if (event.cron === '0 9 * * *') await runTrialReminders(env, ctx);
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const clientIP = getClientIP(request);
    if (request.method === 'GET' && path === '/api/v1/version') return new Response(JSON.stringify({ sha: COMMIT_SHA }), { headers: JSON_HEADERS });
    if (path.startsWith('/api/v1/admin')) return handleAdmin(request, env, path, url, clientIP);

    if ((request.method === 'GET' || request.method === 'HEAD') && path === WEBHOOK_PATH) {
      return new Response('Prompt Polisher webhook endpoint active', {
        status: 200, headers: { 'Content-Type': 'text/plain', ...SECURITY_HEADERS }
      });
    }

    if (request.method === 'POST' && path === WEBHOOK_PATH) {
      return handleGumroadWebhook(request, env, url.searchParams.get('secret'), ctx);
    }

    if (request.method === 'POST' && path.startsWith('/api')) {
      const rl = await rateLimiter.check(env, clientIP, CONFIG.MAX_REQUESTS_PER_IP, CONFIG.RATE_LIMIT_WINDOW);
      if (!rl.allowed) return new Response(JSON.stringify({ error: rl.error }), { status: 429, headers: JSON_HEADERS });
      const ua = validateUserAgent(request);
      if (!ua.valid) return new Response(JSON.stringify({ error: ua.reason }), { status: 403, headers: JSON_HEADERS });
      if (path === '/api/v1/polish') return handlePolish(request, env, clientIP);
      if (path === '/api/v1/trial/email' && request.method === 'POST') return handleTrialEmail(request, env, clientIP);
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: JSON_HEADERS });
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const assetResponse = await env.ASSETS.fetch(request);
      const headers = new Headers(assetResponse.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
      return new Response(assetResponse.body, { status: assetResponse.status, statusText: assetResponse.statusText, headers });
    }

    return new Response('Method not allowed', { status: 405 });
  }
};

const MAX_SKEW_SECONDS = 300;

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function verifyGumroadSignature(raw: string, header: string | null, secrets: string[]): Promise<{ ok: boolean; reason?: string }> {
  if (!header) return { ok: false, reason: 'missing' };
  const m = /(?:^|,)\s*t=(\d+)\s*,\s*v1=([0-9a-fA-F]+)/.exec(header);
  if (!m) return { ok: false, reason: 'malformed' };
  const t = m[1];
  const v1 = m[2].toLowerCase();
  if (Math.abs(Date.now() / 1000 - Number(t)) > MAX_SKEW_SECONDS) return { ok: false, reason: 'stale' };
  for (const sec of secrets) {
    if (!sec) continue;
    const expected = await hmacHex(sec, t + '.' + raw);
    if (timingSafeEqualHex(expected, v1)) return { ok: true };
  }
  return { ok: false, reason: 'bad-signature' };
}

async function handleGumroadWebhook(request: Request, env: Env, secret: string | null, ctx: ExecutionContext): Promise<Response> {
  const raw = await request.text();
  let sigOk = 0;
  const sigHeader = request.headers.get('x-gumroad-signature');
  const signingSecrets = [env.GUMROAD_SIGNING_SECRET, env.GUMROAD_SIGNING_SECRET_PREVIOUS].filter(Boolean) as string[];
  if (sigHeader) {
    const v = await verifyGumroadSignature(raw, sigHeader, signingSecrets);
    if (!v.ok) { console.log('Webhook: signature rejected (' + v.reason + ')'); return new Response('Bad signature', { status: 401 }); }
    sigOk = 1;
  } else {
    if (!secret || secret !== env.WEBHOOK_SECRET) return new Response('Unauthorized', { status: 401 });
    console.log('Webhook: unsigned ping accepted via URL secret (transition mode)');
  }
  try {
    const ct = (request.headers.get('content-type') || '').toLowerCase();
    let body: any = {};
    if (ct.includes('application/json') || raw.trim().startsWith('{')) {
      try { body = JSON.parse(raw); } catch { return new Response('Bad JSON', { status: 400 }); }
    } else {
      for (const [k, val] of new URLSearchParams(raw).entries()) body[k] = val;
    }
    let data: any = body.data || {};
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = {}; } }
    const permalink = body.product_permalink || data.product_permalink || data.permalink || body.permalink;
    if (permalink && permalink !== CONFIG.GUMROAD_PERMALINK) {
      console.log('Webhook: ignoring foreign product ' + permalink);
      return new Response('Foreign product, ignored', { status: 200 });
    }
    const isTest = body.test === 'true' || body.test === true || data.test === true || data.test === 'true';
    if (isTest) { console.log('Webhook: test event ignored'); return new Response('Test event ignored', { status: 200 }); }
    const key = body.license_key || data.license_key;
    if (!key) { console.log('Webhook: missing license_key; keys=' + Object.keys(body).join(',')); return new Response('Missing license_key', { status: 400 }); }
    const email = String(body.email || data.email || 'unknown@gumroad.com');
    const kind = String(body.resource_name || body.event_name || body.event || '').toLowerCase();
    const refunded = body.refunded === 'true' || body.refunded === true || data.refunded === true || data.refunded === 'true';
    const isRevoke = refunded || ['refund','refunds','dispute','disputes','dispute_won','dispute_lost','chargeback','chargedback'].includes(kind);
    const isSale = kind === 'sale' || kind === 'sales';
    const saleId = String(body.sale_id || data.sale_id || ('nosale-' + key));
    const rawHash = await sha256Hex(raw);
    ctx.waitUntil(env.DB.prepare('INSERT OR IGNORE INTO license_events (sale_id,resource_name,license_key,email,sig_ok,raw_hash) VALUES (?,?,?,?,?,?)').bind(saleId, kind || 'unknown', String(key), email, sigOk, rawHash).run());
    if (isRevoke) {
      await env.DB.prepare('INSERT INTO licenses (key,email,max_uses,current_uses,expires_at) VALUES (?,?,0,0,?) ON CONFLICT(key) DO UPDATE SET max_uses=0').bind(String(key), email, new Date().toISOString()).run();
      console.log('Webhook: revoked ' + key);
      return new Response('Revoked', { status: 200 });
    }
    if (isSale) {
      const expiresAt = new Date(Date.now() + CONFIG.PRO_TTL_SECONDS * 1000).toISOString();
      await env.DB.prepare('INSERT OR IGNORE INTO licenses (key,email,max_uses,current_uses,expires_at) VALUES (?,?,?,0,?)').bind(String(key), email, CONFIG.PRO_PROMPTS, expiresAt).run();
      console.log('Webhook: registered ' + key);
      return new Response('OK', { status: 200 });
    }
    return new Response('Event ignored', { status: 200 });
  } catch (e: any) { console.error('Webhook error:', e && e.message ? e.message : e); return new Response('Internal Server Error', { status: 500 }); }
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function handleAdmin(request: Request, env: Env, path: string, url: URL, clientIP: string): Promise<Response> {
  const rl = await rateLimiter.check(env, clientIP, CONFIG.MAX_REQUESTS_PER_IP, CONFIG.RATE_LIMIT_WINDOW);
  if (!rl.allowed) return new Response(JSON.stringify({ error: rl.error }), { status: 429, headers: JSON_HEADERS });
  const adminKey = request.headers.get('x-admin-key');
  if (!adminKey || !env.LICENSE_KEY || !timingSafeEqualStr(adminKey, env.LICENSE_KEY)) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: JSON_HEADERS });
  if (request.method === 'GET' && path === '/api/v1/admin/licenses') {
    const q = url.searchParams.get('q') || '';
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 200);
    const rows = q
      ? await env.DB.prepare('SELECT key,email,max_uses,current_uses,expires_at,created_at FROM licenses WHERE key LIKE ? OR email LIKE ? ORDER BY created_at DESC LIMIT ?').bind('%' + q + '%', '%' + q + '%', limit).all()
      : await env.DB.prepare('SELECT key,email,max_uses,current_uses,expires_at,created_at FROM licenses ORDER BY created_at DESC LIMIT ?').bind(limit).all();
    return new Response(JSON.stringify({ success: true, licenses: rows.results }), { headers: JSON_HEADERS });
  }
  if (request.method === 'GET' && path === '/api/v1/admin/events') {
    const k = url.searchParams.get('license_key') || '';
    const rows = await env.DB.prepare('SELECT sale_id,resource_name,license_key,email,received_at,sig_ok FROM license_events WHERE license_key = ? ORDER BY id DESC LIMIT 100').bind(k).all();
    return new Response(JSON.stringify({ success: true, events: rows.results }), { headers: JSON_HEADERS });
  }
  if (request.method === 'POST' && path === '/api/v1/admin/revoke') {
    const b: any = await request.json().catch(() => ({}));
    const k = String(b.licenseKey || '');
    if (!k) return new Response(JSON.stringify({ error: 'licenseKey required' }), { status: 400, headers: JSON_HEADERS });
    await env.DB.prepare('UPDATE licenses SET max_uses = 0 WHERE key = ?').bind(k).run();
    await env.DB.prepare('INSERT OR IGNORE INTO license_events (sale_id,resource_name,license_key,email,sig_ok,raw_hash) VALUES (?,?,?,?,1,?)').bind('admin-' + k, 'admin_revoke', k, String(b.email || ''), 'admin').run();
    return new Response(JSON.stringify({ success: true, revoked: k }), { headers: JSON_HEADERS });
  }
  return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: JSON_HEADERS });
}


async function runTrialReminders(env: Env, ctx: ExecutionContext): Promise<void> {
  const reminders = [
    { day: 19, col: 'day_19_sent', subject: 'Day 19' },
    { day: 20, col: 'day_20_sent', subject: 'Day 20' },
    { day: 21, col: 'day_21_sent', subject: 'Day 21' }
  ];
  for (const r of reminders) {
    const sql = `SELECT email FROM trial_signups WHERE ${r.col} = 0 AND CAST(julianday('now') - julianday(start_date) AS INTEGER) = ?`;
    const rows: any = await env.DB.prepare(sql).bind(r.day).all();
    for (const row of rows.results) {
      const sent = await sendTrialReminder(row.email, r.day as 19|20|21, env);
      if (sent) await env.DB.prepare(`UPDATE trial_signups SET ${r.col} = 1 WHERE email = ?`).bind(row.email).run();
    }
  }
  console.log('Trial reminders check complete');
}

async function runReconciliation(env: Env, ctx: ExecutionContext): Promise<void> {
  const BATCH_SIZE = 25;
  const now = new Date().toISOString();
  const rows: any = await env.DB.prepare('SELECT key, email, max_uses FROM licenses WHERE max_uses > 0 AND (last_checked_at IS NULL OR last_checked_at < ?) ORDER BY last_checked_at ASC LIMIT ?').bind(new Date(Date.now() - 60 * 60 * 1000).toISOString(), BATCH_SIZE).all();
  if (!rows.results || rows.results.length === 0) { console.log('Reconciliation: no licenses to check'); return; }
  console.log('Reconciliation: checking ' + rows.results.length + ' licenses');
  for (const row of rows.results) {
    try {
      const result = await verifyGumroadLicense(row.key);
      if (result.status === 'invalid' || result.refunded || result.chargebacked || result.disabled) {
        await env.DB.prepare('UPDATE licenses SET max_uses = 0 WHERE key = ?').bind(row.key).run();
        await env.DB.prepare('INSERT OR IGNORE INTO license_events (sale_id,resource_name,license_key,email,sig_ok,raw_hash) VALUES (?,?,?,?,1,?)').bind('reconcile-' + row.key, 'reconcile_revoke', row.key, row.email || '', 'reconcile').run();
        console.log('Reconciliation: revoked ' + row.key + ' (status=' + result.status + ', refunded=' + result.refunded + ', chargebacked=' + result.chargebacked + ', disabled=' + result.disabled + ')');
      }
      await env.DB.prepare('UPDATE licenses SET last_checked_at = ? WHERE key = ?').bind(now, row.key).run();
    } catch (e: any) {
      console.error('Reconciliation: error checking ' + row.key + ': ' + e.message);
    }
  }
  console.log('Reconciliation: batch complete');
}


async function handleTrialEmail(request: Request, env: Env, clientIP: string): Promise<Response> {
  try {
    const body: any = await request.json();
    if (!body.email || !body.email.includes('@')) return new Response(JSON.stringify({ error: 'Invalid email' }), { status: 400, headers: JSON_HEADERS });
    const success = await updateTrialEmail(env, clientIP, body.email);
    if (!success) return new Response(JSON.stringify({ error: 'Trial not found' }), { status: 404, headers: JSON_HEADERS });
    return new Response(JSON.stringify({ success: true }), { headers: JSON_HEADERS });
  } catch (e: any) { return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: JSON_HEADERS }); }
}

async function handlePolish(request: Request, env: Env, clientIP: string): Promise<Response> {
  try {
    const body: PolishRequest = await request.json();
    const { prompt, licenseKey, context = '', turnstileToken } = body;
    const validation = validatePrompt(prompt);
    if (!validation.valid) return new Response(JSON.stringify({ error: validation.error }), { status: 400, headers: JSON_HEADERS });

    let isPro = false;
    let remainingPrompts = CONFIG.FREE_PROMPTS;
    let daysRemaining: number | undefined = undefined;

    if (licenseKey) {
      const masterKey = env.LICENSE_KEY;
      if (masterKey && licenseKey === masterKey) { isPro = true; remainingPrompts = 999999; }
      else {
        const existing: any = await env.DB.prepare("SELECT * FROM licenses WHERE key = ?").bind(licenseKey).first();
        if (existing) {
          if (existing.expires_at && new Date(existing.expires_at) < new Date())
            return new Response(JSON.stringify({ error: 'License has expired.' }), { status: 401, headers: JSON_HEADERS });
          if (existing.current_uses >= existing.max_uses)
            return new Response(JSON.stringify({ error: 'Your prompt allowance is exhausted.' }), { status: 402, headers: JSON_HEADERS });
          await env.DB.prepare("UPDATE licenses SET current_uses = current_uses + 1 WHERE key = ?").bind(licenseKey).run();
          isPro = true; remainingPrompts = existing.max_uses - (existing.current_uses + 1);
        } else {
          return new Response(JSON.stringify({ error: 'License not found. Please contact support.' }), { status: 401, headers: JSON_HEADERS });
        }
      }
    }

    if (!isPro) {
      if (!turnstileToken) return new Response(JSON.stringify({ error: 'Human verification required.' }), { status: 403, headers: JSON_HEADERS });
      const verified = await verifyTurnstile(turnstileToken, clientIP, env.TURNSTILE_SECRET_KEY || '');
      if (!verified) return new Response(JSON.stringify({ error: 'Human verification failed. Please try again.' }), { status: 403, headers: JSON_HEADERS });
      const tzOffset = parseInt(request.headers.get('X-Timezone-Offset') || '0', 10);
      const trialCheck = await checkFreeTrialEligibility(env, clientIP, tzOffset);
      if (!trialCheck.allowed) {
        const status = trialCheck.reason === 'email_required' ? 403 : 402;
        return new Response(JSON.stringify({ error: trialCheck.reason, days_remaining: daysRemaining }), { status, headers: JSON_HEADERS });
      }
      await recordFreeUsage(env, clientIP, trialCheck.state!);
      remainingPrompts = Math.max(0, CONFIG.TRIAL_DAILY_LIMIT - trialCheck.state!.prompts_used_today);
      daysRemaining = trialCheck.days_remaining;
    }

    const result = await polishPrompt(prompt, { isPro }, env, context);
    if (!result.success || !result.result)
      return new Response(JSON.stringify({ error: result.error || 'Polish failed.' }), { status: 500, headers: JSON_HEADERS });

    return new Response(JSON.stringify({ success: true, ...result.result, remainingPrompts, days_remaining: daysRemaining, metadata: result.metadata }), { headers: JSON_HEADERS });
  } catch (e: any) { return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: JSON_HEADERS }); }
}
