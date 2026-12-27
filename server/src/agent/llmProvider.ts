import { createGroq } from '@ai-sdk/groq';
import { LanguageModelV1 } from '@ai-sdk/provider';

export type ProviderId = 'groq';

export interface ResolvedModel {
  provider: ProviderId;
  modelId: string;
  model: LanguageModelV1;
  inputCostPer1M: number;
  outputCostPer1M: number;
}

export interface LlmConfigInput {
  provider?: string;
  apiKey?: string;
  model?: string;
}

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';

function createOptimizedGroqFetch(): typeof fetch {
  return async (input, init) => {
    let nextInit = init;
    if (init?.body && typeof init.body === 'string') {
      try {
        const parsed = JSON.parse(init.body) as Record<string, unknown>;
        if (typeof parsed.model === 'string' && parsed.model.includes('gpt-oss')) {
          parsed.reasoning_effort = 'low';
        }
        nextInit = { ...init, body: JSON.stringify(parsed) };
      } catch {
        // leave body untouched if not JSON
      }
    }

    let res = await fetch(input, nextInit);
    // Auto-pace on Groq free-tier 8,000 TPM rate limits (up to 2 retries)
    for (let attempt = 0; attempt < 2 && res.status === 429; attempt++) {
      const retryHeader = Number(res.headers.get('retry-after') ?? '0');
      let waitSec = retryHeader;
      if (!waitSec) {
        try {
          const errClone = await res.clone().json() as { error?: { message?: string } };
          const m = /try again in\s+([\d.]+)s/i.exec(errClone?.error?.message ?? '');
          if (m) waitSec = Number(m[1]);
        } catch {
          // ignore
        }
      }
      if (waitSec > 0 && waitSec <= 25) {
        await new Promise((r) => setTimeout(r, Math.ceil(waitSec * 1000) + 250));
        res = await fetch(input, nextInit);
      } else {
        break;
      }
    }
    return res;
  };
}

export function resolveLanguageModel(override?: LlmConfigInput): ResolvedModel | null {
  const groqKey = override?.apiKey?.trim() || process.env.GROQ_API_KEY?.trim();
  if (!groqKey) return null;

  const modelId = override?.model?.trim() || process.env.LLM_MODEL?.trim() || DEFAULT_GROQ_MODEL;
  const groq = createGroq({
    apiKey: groqKey,
    fetch: createOptimizedGroqFetch(),
  });

  return {
    provider: 'groq',
    modelId,
    model: groq(modelId),
    inputCostPer1M: 0.075,
    outputCostPer1M: 0.3,
  };
}

export function estimateCostUsd(
  resolved: ResolvedModel,
  promptTokens: number,
  completionTokens: number
): number {
  const inputCost = (promptTokens / 1_000_000) * resolved.inputCostPer1M;
  const outputCost = (completionTokens / 1_000_000) * resolved.outputCostPer1M;
  return Number((inputCost + outputCost).toFixed(6));
}
