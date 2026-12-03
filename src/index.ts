import { CONFIG } from './config';
import { verifyGumroadLicense } from './auth/gumroad';
import { RateLimiter, checkFreeTrialEligibility, recordFreeUsage } from './auth/rateLimiter';
import { getClientIP, validateUserAgent } from './auth/fingerprint';
import { polishPrompt } from './polish/polisher';
import { validatePrompt } from './polish/sanitizer';
import { Env, PolishRequest } from './types';

const rateLimiter = new RateLimiter();

const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; worker-src blob: https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
};
const JSON_HEADERS = { ...SECURITY_HEADERS, 'Content-Type': 'application/json' };

async function verifyTurnstile(token: string, ip: string, secret: string): Promise<boolean> {
  if (!secret || !token) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, remoteip: ip })
    });
    const data: any = await res.json();
    return data.success === true;
  } catch (e) {
    console.error('Turnstile verification error:', e);
    return false;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const clientIP = getClientIP(request);

    if (request.method === 'POST' && path.startsWith('/api')) {
      const rl = await rateLimiter.check(env, clientIP, CONFIG.MAX_REQUESTS_PER_IP, CONFIG.RATE_LIMIT_WINDOW);
      if (!rl.allowed) return new Response(JSON.stringify({ error: rl.error }), { status: 429, headers: JSON_HEADERS });
      const ua = validateUserAgent(request);
      if (!ua.valid) return new Response(JSON.stringify({ error: ua.reason }), { status: 403, headers: JSON_HEADERS });
      if (path === '/api/v1/polish') return handlePolish(request, env, clientIP);
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: JSON_HEADERS });
    }

    if (request.method === 'GET') {
      const assetResponse = await env.ASSETS.fetch(request);
      const headers = new Headers(assetResponse.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        headers.set(k, v);
      }
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers: headers
      });
    }

    return new Response('Method not allowed', { status: 405 });
  }
};

async function handlePolish(request: Request, env: Env, clientIP: string): Promise<Response> {
  try {
    const body: PolishRequest = await request.json();
    const { prompt, licenseKey, context = '', turnstileToken } = body;

    const validation = validatePrompt(prompt);
    if (!validation.valid) return new Response(JSON.stringify({ error: validation.error }), { status: 400, headers: JSON_HEADERS });

    let isPro = false;
    let remainingPrompts = CONFIG.FREE_PROMPTS;

    // 1. Check License Key (Pro users skip Turnstile and IP limits)
    if (licenseKey) {
      const masterKey = env.LICENSE_KEY;
      if (masterKey && licenseKey === masterKey) {
        isPro = true;
        remainingPrompts = 999999;
      } else {
        // Check D1 for existing license
        const existing: any = await env.DB.prepare("SELECT * FROM licenses WHERE key = ?").bind(licenseKey).first();
        
        if (existing) {
          // Check expiry
          if (existing.expires_at && new Date(existing.expires_at) < new Date()) {
            return new Response(JSON.stringify({ error: 'License has expired.' }), { status: 401, headers: JSON_HEADERS });
          }
          // Check usage
          if (existing.current_uses >= existing.max_uses) {
            return new Response(JSON.stringify({ error: 'Your prompt allowance is exhausted.' }), { status: 402, headers: JSON_HEADERS });
          }
          // Increment usage
          await env.DB.prepare("UPDATE licenses SET current_uses = current_uses + 1 WHERE key = ?").bind(licenseKey).run();
          isPro = true;
          remainingPrompts = existing.max_uses - (existing.current_uses + 1);
        } else {
          // Verify with Gumroad and insert into D1
          const g = await verifyGumroadLicense(licenseKey);
          if (g.status === 'valid') {
            const expiresAt = new Date(Date.now() + CONFIG.PRO_TTL_SECONDS * 1000).toISOString();
            await env.DB.prepare(
              "INSERT INTO licenses (key, email, max_uses, current_uses, expires_at) VALUES (?, ?, ?, ?, ?)"
            ).bind(licenseKey, g.email, CONFIG.PRO_PROMPTS, 1, expiresAt).run();
            isPro = true;
            remainingPrompts = CONFIG.PRO_PROMPTS - 1;
          } else if (g.status === 'invalid') {
            return new Response(JSON.stringify({ error: 'Invalid or expired license key.' }), { status: 401, headers: JSON_HEADERS });
          } else {
            return new Response(JSON.stringify({ error: 'Payment provider temporarily unreachable.' }), { status: 503, headers: JSON_HEADERS });
          }
        }
      }
    }

    // 2. Free Tier: Verify Turnstile + IP Rate Limit
    if (!isPro) {
      if (!turnstileToken) {
        return new Response(JSON.stringify({ error: 'Human verification required.' }), { status: 403, headers: JSON_HEADERS });
      }
      
      const verified = await verifyTurnstile(turnstileToken, clientIP, env.TURNSTILE_SECRET_KEY || '');
      if (!verified) {
        return new Response(JSON.stringify({ error: 'Human verification failed. Please try again.' }), { status: 403, headers: JSON_HEADERS });
      }

      const trial = await checkFreeTrialEligibility(env, clientIP);
      if (!trial.allowed) return new Response(JSON.stringify({ error: trial.reason }), { status: 402, headers: JSON_HEADERS });
      await recordFreeUsage(env, clientIP);
      const used = parseInt((await env.PROMPT_KEYS?.get('trial_ip:' + clientIP)) || '0', 10);
      remainingPrompts = Math.max(0, CONFIG.FREE_PROMPTS - used);
    }

    // 3. Polish
    const result = await polishPrompt(prompt, { isPro }, env, context);
    if (!result.success || !result.result) {
      return new Response(JSON.stringify({ error: result.error || 'Polish failed.' }), { status: 500, headers: JSON_HEADERS });
    }

    return new Response(JSON.stringify({
      success: true, ...result.result, remainingPrompts, metadata: result.metadata
    }), { headers: JSON_HEADERS });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: JSON_HEADERS });
  }
}
