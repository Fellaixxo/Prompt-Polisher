import { CONFIG } from '../config';
import { Env } from '../types';

export class RateLimiter {
  async check(env: Env, identifier: string, limit: number, windowSeconds: number = CONFIG.RATE_LIMIT_WINDOW): Promise<{ allowed: boolean; retryAfter?: number; error?: string }> {
    if (!env.PROMPT_KEYS) return { allowed: true };
    const now = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(now / windowSeconds);
    const kvKey = `ratelimit:${identifier}:${bucket}`;
    const current = parseInt(await env.PROMPT_KEYS.get(kvKey) || "0", 10);
    if (current >= limit) {
      return { allowed: false, retryAfter: windowSeconds - (now % windowSeconds), error: "Rate limit exceeded." };
    }
    await env.PROMPT_KEYS.put(kvKey, (current + 1).toString(), { expirationTtl: windowSeconds * 2 });
    return { allowed: true };
  }
}

interface TrialState {
  start_date: string; // ISO Date
  last_used_date: string; // YYYY-MM-DD (Local)
  prompts_used_today: number;
  email: string | null;
}

function getLocalDate(offsetMinutes: number): string {
  const now = new Date();
  const localTime = new Date(now.getTime() + (offsetMinutes * 60000));
  return localTime.toISOString().split('T')[0];
}

function getDaysSinceStart(startDateStr: string, offsetMinutes: number): number {
  const start = new Date(startDateStr);
  const nowLocal = new Date(new Date().getTime() + (offsetMinutes * 60000));
  const diffTime = Math.abs(nowLocal.getTime() - start.getTime());
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24)); 
}

export async function checkFreeTrialEligibility(env: Env, ip: string, offsetMinutes: number = 0): Promise<{ allowed: boolean; reason?: string; state?: TrialState; days_remaining?: number }> {
  if (!env.PROMPT_KEYS) return { allowed: false, reason: "Service unavailable." };
  
  const ipKey = `trial_ip:${ip}`;
  const rawState = await env.PROMPT_KEYS.get(ipKey);
  let state: TrialState = rawState ? JSON.parse(rawState) : null;
  const todayLocal = getLocalDate(offsetMinutes);

  // 1. Initialize if new
  if (!state) {
    state = {
      start_date: new Date().toISOString(),
      last_used_date: todayLocal,
      prompts_used_today: 0,
      email: null
    };
  }

  // 2. Check Expiration (21 Days)
  const daysActive = getDaysSinceStart(state.start_date, offsetMinutes);
  const daysRemaining = CONFIG.TRIAL_DURATION_DAYS - daysActive;
  
  if (daysRemaining <= 0) {
    return { allowed: false, reason: "Your 21-day free trial has expired. Please upgrade to Pro.", days_remaining: 0 };
  }

  // 3. Soft Gate (Day 4 requires email)
  if (daysActive >= CONFIG.TRIAL_SOFT_GATE_DAY && !state.email) {
    return { allowed: false, reason: "email_required", days_remaining: daysRemaining };
  }

  // 4. Daily Reset Logic
  if (state.last_used_date !== todayLocal) {
    state.prompts_used_today = 0;
    state.last_used_date = todayLocal;
  }

  // 5. Check Daily Limit
  if (state.prompts_used_today >= CONFIG.TRIAL_DAILY_LIMIT) {
    return { allowed: false, reason: "Daily limit reached. Your allowance resets at midnight.", days_remaining: daysRemaining };
  }

  return { allowed: true, state, days_remaining: daysRemaining };
}

export async function recordFreeUsage(env: Env, ip: string, state: TrialState): Promise<void> {
  if (!env.PROMPT_KEYS) return;
  state.prompts_used_today += 1;
  await env.PROMPT_KEYS.put(`trial_ip:${ip}`, JSON.stringify(state), { expirationTtl: CONFIG.TRIAL_TTL_SECONDS });
}

export async function updateTrialEmail(env: Env, ip: string, email: string): Promise<boolean> {
  const ipKey = `trial_ip:${ip}`;
  const rawState = await env.PROMPT_KEYS.get(ipKey);
  if (!rawState) return false;
  const state: TrialState = JSON.parse(rawState);
  state.email = email;
  await env.PROMPT_KEYS.put(ipKey, JSON.stringify(state), { expirationTtl: CONFIG.TRIAL_TTL_SECONDS });
  
      // NEW: Log to D1 for cron reminders
      try {
        const startDate = state.start_date.split('T')[0];
        await env.DB.prepare(`INSERT OR IGNORE INTO trial_signups (email, ip_hash, start_date) VALUES (?, ?, ?)`).bind(email, ip, startDate).run();
      } catch (e) { console.error('D1 signup log failed:', e); }

      return true;
}
