/**
 * Multi-provider LLM abstraction.
 * Supports Claude, OpenAI, Gemini, and Grok (xAI).
 * Claude goes through the official SDK; the others use plain fetch.
 */

import Anthropic from '@anthropic-ai/sdk';

export type LLMProvider = 'claude' | 'openai' | 'gemini' | 'grok';

export interface LLMConfig {
  provider: LLMProvider;
  apiKey: string;
}

export const PROVIDER_INFO: Record<LLMProvider, { label: string; placeholder: string; prefix: string }> = {
  claude: { label: 'Claude (Anthropic)', placeholder: 'sk-ant-...', prefix: 'sk-ant-' },
  openai: { label: 'OpenAI', placeholder: 'sk-...', prefix: 'sk-' },
  gemini: { label: 'Gemini (Google)', placeholder: 'AIza...', prefix: 'AIza' },
  grok: { label: 'Grok (xAI)', placeholder: 'xai-...', prefix: 'xai-' },
};

// Model IDs can be overridden per deployment with RH_MODEL_<PROVIDER>.
// Only the Claude ID has been moved to the current generation; the other three
// are unchanged and should be checked against each provider's model list.
const MODELS: Record<LLMProvider, string> = {
  claude: process.env.RH_MODEL_CLAUDE || 'claude-fable-5-2',
  openai: process.env.RH_MODEL_OPENAI || 'gpt-4o',
  gemini: process.env.RH_MODEL_GEMINI || 'gemini-2.0-flash',
  grok: process.env.RH_MODEL_GROK || 'grok-3',
};

export type Effort = 'low' | 'medium' | 'high';

export interface CallOptions {
  /** Ask the provider's own search tool for live results (OpenAI, Gemini, Grok). */
  webSearch?: boolean;
  /**
   * Claude only: let the model search and open pages itself, and report back
   * which URLs it actually saw so callers can check citations against them.
   */
  research?: { maxSearches?: number; maxFetches?: number };
  /** Ignored by Claude, which no longer accepts sampling parameters. */
  temperature?: number;
  /**
   * Claude only: how much reasoning to spend. Defaults to 'medium' so the
   * multi-call pipelines finish inside one request's time limit.
   */
  effort?: Effort;
}

export interface SeenSource {
  url: string;
  title?: string;
  /** 'fetched' = the model opened the page; 'searched' = it appeared in results. */
  via: 'fetched' | 'searched';
}

export interface LLMResult {
  text: string | null;
  /** URLs the model demonstrably saw during this call. Empty when unknown. */
  sources: SeenSource[];
  /** True when `sources` is a trustworthy record of what the model read. */
  sourcesTracked: boolean;
  model: string;
}

export async function callLLM(config: LLMConfig, prompt: string, maxTokens = 4096, options?: CallOptions): Promise<string | null> {
  return (await callLLMDetailed(config, prompt, maxTokens, options)).text;
}

export async function callLLMDetailed(config: LLMConfig, prompt: string, maxTokens = 4096, options?: CallOptions): Promise<LLMResult> {
  const temp = options?.temperature;
  const untracked = (text: string | null, provider: LLMProvider): LLMResult =>
    ({ text, sources: [], sourcesTracked: false, model: MODELS[provider] });
  // Providers other than Claude use their built-in search when research is asked for.
  const search = options?.webSearch || !!options?.research;
  switch (config.provider) {
    case 'claude':
      return callClaude(config.apiKey, prompt, maxTokens, options);
    case 'openai':
      return untracked(await callOpenAI(config.apiKey, prompt, maxTokens, search, temp), 'openai');
    case 'gemini':
      return untracked(await callGemini(config.apiKey, prompt, maxTokens, search, temp), 'gemini');
    case 'grok':
      return untracked(await callGrok(config.apiKey, prompt, maxTokens, search, temp), 'grok');
    default:
      return { text: null, sources: [], sourcesTracked: false, model: '' };
  }
}

// Thinking is always on for this model and counts toward max_tokens, so small
// caps that suited older models would cut answers off mid-JSON.
const CLAUDE_MIN_MAX_TOKENS = 32000;
const MAX_PAUSE_RESUMES = 4;

async function callClaude(apiKey: string, prompt: string, maxTokens: number, options?: CallOptions): Promise<LLMResult> {
  const client = new Anthropic({ apiKey });
  const research = options?.research;

  const tools = research
    ? [
        { type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: research.maxSearches ?? 6 },
        { type: 'web_fetch_20260209' as const, name: 'web_fetch' as const, max_uses: research.maxFetches ?? 4 },
      ]
    : undefined;

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: prompt }];
  const sources = new Map<string, SeenSource>();
  const textParts: string[] = [];
  let servedBy = MODELS.claude;

  try {
    for (let turn = 0; turn <= MAX_PAUSE_RESUMES; turn++) {
      // Streamed because research turns can run for minutes.
      const message = await client.beta.messages
        .stream({
          model: MODELS.claude,
          max_tokens: Math.max(maxTokens, CLAUDE_MIN_MAX_TOKENS),
          output_config: { effort: options?.effort ?? 'medium' },
          // If a safety classifier declines, the API reruns the request on a
          // fallback model inside the same call.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          ...(tools ? { tools } : {}),
          messages,
        })
        .finalMessage();

      servedBy = message.model;
      for (const block of message.content) {
        if (block.type === 'text') textParts.push(block.text);
        else collectSources(block, sources);
      }

      if (message.stop_reason === 'refusal') {
        const category = message.stop_details?.category;
        throw new Error(`Claude declined this request${category ? ` (${category})` : ''}.`);
      }
      if (message.stop_reason === 'max_tokens') {
        throw new Error('Claude ran out of output tokens before finishing its answer.');
      }
      // A long search turn pauses; sending the turn back unchanged resumes it.
      if (message.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content: message.content });
        continue;
      }
      break;
    }
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error('Claude API key was rejected. Check it in Settings.');
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw new Error('Claude rate limit reached. Wait a minute and try again.');
    }
    if (err instanceof Anthropic.APIError) {
      throw new Error(`Claude API error ${err.status ?? ''}: ${err.message.slice(0, 200)}`);
    }
    throw err;
  }

  return {
    text: textParts.join('') || null,
    sources: [...sources.values()],
    sourcesTracked: !!research,
    model: servedBy,
  };
}

/**
 * Pull every URL out of a search or fetch result block. The walk is by key
 * rather than by exact shape so it keeps working if result blocks gain fields.
 */
function collectSources(block: unknown, into: Map<string, SeenSource>): void {
  const type = (block as { type?: string })?.type ?? '';
  if (!type.includes('web_search') && !type.includes('web_fetch')) return;
  const via: SeenSource['via'] = type.includes('web_fetch') ? 'fetched' : 'searched';

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (typeof obj.url === 'string' && obj.url.startsWith('http')) {
      const key = normalizeUrl(obj.url);
      const existing = into.get(key);
      // A fetch outranks a search hit for the same page.
      if (!existing || (existing.via === 'searched' && via === 'fetched')) {
        into.set(key, { url: obj.url, title: typeof obj.title === 'string' ? obj.title : existing?.title, via });
      }
    }
    Object.values(obj).forEach(walk);
  };
  walk(block);
}

/** Compare URLs without scheme, www, fragment, query string or trailing slash. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

async function callOpenAI(apiKey: string, prompt: string, maxTokens: number, webSearch?: boolean, temperature?: number): Promise<string | null> {
  // Use Responses API with web search when requested
  if (webSearch) {
    try {
      return await callOpenAIWithSearch(apiKey, prompt, maxTokens);
    } catch {
      // Fall back to standard chat completions if Responses API fails
    }
  }

  const body: Record<string, unknown> = {
    model: MODELS.openai,
    max_tokens: maxTokens,
    messages: [{ role: 'user', content: prompt }],
  };
  if (temperature !== undefined) body.temperature = temperature;

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`OpenAI API error ${response.status}: ${err.slice(0, 200)}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content ?? null;
}

async function callOpenAIWithSearch(apiKey: string, prompt: string, maxTokens: number): Promise<string | null> {
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: MODELS.openai,
      max_output_tokens: maxTokens,
      tools: [{ type: 'web_search_preview' }],
      input: prompt,
    }),
  });

  if (!response.ok) throw new Error('Responses API failed');

  const data = await response.json();
  // Extract text from the response output
  const textOutput = data.output?.find((o: { type: string }) => o.type === 'message');
  return textOutput?.content?.[0]?.text ?? null;
}

async function callGemini(apiKey: string, prompt: string, maxTokens: number, webSearch?: boolean, temperature?: number): Promise<string | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODELS.gemini}:generateContent?key=${apiKey}`;
  const genConfig: Record<string, unknown> = { maxOutputTokens: maxTokens };
  if (temperature !== undefined) genConfig.temperature = temperature;
  const body: Record<string, unknown> = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: genConfig,
  };

  // Enable Google Search grounding when web search is requested
  if (webSearch) {
    body.tools = [{ google_search: {} }];
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Gemini API error ${response.status}: ${err.slice(0, 200)}`);
  }

  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
}

async function callGrok(apiKey: string, prompt: string, maxTokens: number, webSearch?: boolean, temperature?: number): Promise<string | null> {
  // xAI Grok uses OpenAI-compatible API with optional live search
  const body: Record<string, unknown> = {
    model: MODELS.grok,
    max_tokens: maxTokens,
    messages: [{ role: 'user', content: prompt }],
  };
  if (temperature !== undefined) body.temperature = temperature;

  // Enable Grok's live web search
  if (webSearch) {
    body.search_parameters = { mode: 'auto' };
  }

  const response = await fetch('https://api.x.ai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Grok API error ${response.status}: ${err.slice(0, 200)}`);
  }

  const data = await response.json();
  return data.choices?.[0]?.message?.content ?? null;
}
