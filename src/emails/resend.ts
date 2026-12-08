export async function sendTrialReminder(to: string, day: 19 | 20 | 21, env: any): Promise<boolean> {
  const subjects: Record<number, string> = {
    19: "The 'Role-Task-Context' framework (and how to use it)",
    20: "Stop staring at the blank page",
    21: "Last chance to keep your workflow"
  };
  const htmls: Record<number, string> = {
    19: "<p>Most prompts fail because they lack structure. Try this: <b>Role</b> (Act as a Senior Copywriter), <b>Task</b> (Write a cold email), <b>Context</b> (Audience is SaaS founders). Prompt Polisher automates this. You have 3 days left in your free trial.</p>",
    20: "<p>Don't go back to manual prompting. See the difference between a rough idea and a polished masterpiece. 2 days left in your trial.</p>",
    21: "<p>Your 21-day free access expires at midnight. Upgrade to Pro to keep your daily prompts coming.</p>"
  };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'onboarding@resend.dev', to: [to], subject: subjects[day], html: htmls[day] })
    });
    if (!res.ok) { console.error('Resend error:', await res.text()); return false; }
    return true;
  } catch (e) { console.error('Resend fetch failed:', e); return false; }
}
