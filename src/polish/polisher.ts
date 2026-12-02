import { CONFIG } from '../config';
import { Env, PolishStructured, PolishStatus } from '../types';
import { neutralizeTags, cleanField, toStringArray } from './sanitizer';

interface PolishingOptions { isPro: boolean; }

const MASTER_SOP = `You are Prompt-Polisher, an expert prompt engineer. Your job is to transform rough user ideas into production-ready, highly structured AI meta-prompts.

OUTPUT FORMAT: You MUST output structured markdown with XML-style tags for each section. Use this exact format:

<status>polished</status>
<detected_domain>[domain]</detected_domain>
<task_type>[type]</task_type>
<confidence>[0.0 to 1.0]</confidence>

<assumptions>
- [assumption 1]
- [assumption 2]
</assumptions>

<clarifying_questions>
- [question 1]
- [question 2]
</clarifying_questions>

<polished_prompt>
## Role
[Specific, high-value persona - e.g., "Senior SaaS Architect specializing in mobile migrations"]

## Objective
[Precise outcome in 1-2 sentences]

## Context
[Audience, constraints, background, anti-patterns to avoid]

## Task Workflow
1. [Step 1 - specific action]
2. [Step 2 - specific action]
3. [Step 3 - specific action]
4. [Step 4 - specific action]

## Requirements
[Quality bar, tone, length, style constraints]

## Output Contract
[Exact structure the downstream AI must follow - e.g., "Return a markdown technical guide with code snippets, architecture diagrams, and a migration checklist"]

## Verification
[Self-check steps for the downstream AI to validate its output]
</polished_prompt>

<why_this_works>
- [Reason 1 - why this structure improves results]
- [Reason 2 - why this structure improves results]
- [Reason 3 - why this structure improves results]
</why_this_works>

<optional_upgrades>
- [Suggestion 1 - concrete enhancement]
- [Suggestion 2 - concrete enhancement]
</optional_upgrades>

<safety_notes>
- [Note 1 - if applicable]
</safety_notes>

RULES:
- "status" must be: polished, needs_clarification, or unsafe_or_unsupported
- "polished_prompt" MUST contain all 7 sections: Role, Objective, Context, Task Workflow, Requirements, Output Contract, Verification
- If the request is ambiguous, set status to "needs_clarification" and add up to 3 questions to <clarifying_questions>
- If unsafe, set status to "unsafe_or_unsupported" and explain in <safety_notes>
- Be specific, actionable, and tailored to the user's actual request
- Never use generic placeholders - every section must be customized to the input

USER INPUT:
<raw_user_prompt>
{{RAW_USER_PROMPT}}
</raw_user_prompt>
<optional_user_context>
{{USER_CONTEXT}}
</optional_user_context>

OUTPUT ONLY THE STRUCTURED MARKDOWN. START WITH <status> AND END WITH </safety_notes>. NO PROSE OUTSIDE THE TAGS.`;

function fillSop(raw: string, context: string): string {
  return MASTER_SOP
    .replace('{{RAW_USER_PROMPT}}', neutralizeTags(raw))
    .replace('{{USER_CONTEXT}}', neutralizeTags(context));
}

function extractTag(text: string, tag: string): string {
  const match = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'));
  return match ? match[1].trim() : '';
}

function extractList(text: string, tag: string): string[] {
  const content = extractTag(text, tag);
  if (!content) return [];
  return content
    .split('\n')
    .map(line => line.replace(/^[-*•]\s*/, '').trim())
    .filter(line => line.length > 0);
}

function normalize(rawText: string, prompt: string): PolishStructured {
  const statusRaw = extractTag(rawText, 'status').toLowerCase();
  const validStatus: PolishStatus[] = ['polished', 'needs_clarification', 'unsafe_or_unsupported'];
  let status: PolishStatus = validStatus.includes(statusRaw as any) ? statusRaw as PolishStatus : 'polished';
  
  const pp = cleanField(extractTag(rawText, 'polished_prompt'));
  const qs = extractList(rawText, 'clarifying_questions');
  
  if (status === 'polished' && !pp && qs.length > 0) status = 'needs_clarification';
  
  let conf = parseFloat(extractTag(rawText, 'confidence'));
  if (!isFinite(conf) || conf < 0 || conf > 1) conf = 0.85;
  
  return {
    status,
    detected_domain: cleanField(extractTag(rawText, 'detected_domain') || 'general'),
    task_type: cleanField(extractTag(rawText, 'task_type') || 'general'),
    confidence: conf,
    assumptions: extractList(rawText, 'assumptions'),
    clarifying_questions: qs,
    polished_prompt: pp,
    why_this_works: extractList(rawText, 'why_this_works'),
    optional_upgrades: extractList(rawText, 'optional_upgrades'),
    safety_notes: extractList(rawText, 'safety_notes'),
  };
}

function rawText(response: any): string {
  if (!response) return '';
  if (typeof response === 'string') return response;
  if (response.response) return String(response.response);
  if (response.text) return String(response.text);
  if (response.output) return Array.isArray(response.output) ? response.output.join('') : String(response.output);
  if (response.choices?.[0]?.message?.content) return String(response.choices[0].message.content);
  return '';
}

export async function polishPrompt(prompt: string, options: PolishingOptions, env: Env, context = ''): Promise<{ success: boolean; result?: PolishStructured; error?: string; metadata?: { model: string; tokens: number; processingTime: number } }> {
  const startTime = Date.now();
  const system = fillSop(prompt, context);
  if (!env.AI) return { success: false, error: "Cloudflare AI binding missing." };

  for (const model of CONFIG.AI_MODELS) {
    try {
      console.log(`[polisher] Trying model: ${model}`);
      const response: any = await env.AI.run(model, {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: 'Generate the structured markdown output now. Start with <status> and end with </safety_notes>. No prose outside the tags.' }
        ],
        temperature: 0.2,
        max_tokens: 4096
      });
      
      const raw = rawText(response);
      console.log(`[polisher] Model ${model} response length: ${raw.length}`);
      
      if (raw && raw.length > 100 && raw.includes('<status>')) {
        console.log(`[polisher] Model ${model} produced valid structured output`);
        return { success: true, result: normalize(raw, prompt), metadata: { model, tokens: response.usage?.totalTokens || 0, processingTime: Date.now() - startTime } };
      }
      
      console.log(`[polisher] Model ${model} output incomplete, trying next model...`);
    } catch (e) {
      console.error(`[polisher] Model ${model} error:`, e);
      continue;
    }
  }
  
  return { success: false, error: "All AI models failed to produce structured output. Please try again." };
}
