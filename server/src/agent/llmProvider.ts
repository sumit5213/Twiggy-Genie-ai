import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createGroq } from '@ai-sdk/groq';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { LanguageModelV1 } from '@ai-sdk/provider';

export type ProviderId = 'google' | 'openai' | 'groq' | 'openrouter';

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

export function resolveLanguageModel(override?: LlmConfigInput): ResolvedModel | null {
  const requestedProvider = (
    override?.provider ||
    process.env.LLM_PROVIDER ||
    'auto'
  )
    .trim()
    .toLowerCase();

  const googleKey =
    (requestedProvider === 'google' ? override?.apiKey : undefined) ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  const openaiKey =
    (requestedProvider === 'openai' ? override?.apiKey : undefined) ||
    process.env.OPENAI_API_KEY;
  const groqKey =
    (requestedProvider === 'groq' ? override?.apiKey : undefined) ||
    process.env.GROQ_API_KEY;
  const openrouterKey =
    (requestedProvider === 'openrouter' ? override?.apiKey : undefined) ||
    process.env.OPENROUTER_API_KEY;

  const modelOverride = override?.model || process.env.LLM_MODEL;

  const pickGoogle = (): ResolvedModel | null => {
    if (!googleKey) return null;
    const modelId = modelOverride || 'gemini-2.5-flash';
    const google = createGoogleGenerativeAI({ apiKey: googleKey });
    return {
      provider: 'google',
      modelId,
      model: google(modelId),
      inputCostPer1M: 0.15,
      outputCostPer1M: 0.6,
    };
  };

  const pickOpenAI = (): ResolvedModel | null => {
    if (!openaiKey) return null;
    const modelId = modelOverride || 'gpt-4o-mini';
    const openai = createOpenAI({ apiKey: openaiKey });
    return {
      provider: 'openai',
      modelId,
      model: openai(modelId),
      inputCostPer1M: 0.15,
      outputCostPer1M: 0.6,
    };
  };

  const pickGroq = (): ResolvedModel | null => {
    if (!groqKey) return null;
    const modelId = modelOverride || 'llama-3.3-70b-versatile';
    const groq = createGroq({ apiKey: groqKey });
    return {
      provider: 'groq',
      modelId,
      model: groq(modelId),
      inputCostPer1M: 0.59,
      outputCostPer1M: 0.79,
    };
  };

  const pickOpenRouter = (): ResolvedModel | null => {
    if (!openrouterKey) return null;
    const modelId = modelOverride || 'google/gemini-2.5-flash';
    const openrouter = createOpenAICompatible({
      name: 'openrouter',
      baseURL: 'https://openrouter.ai/api/v1',
      apiKey: openrouterKey,
      headers: {
        'HTTP-Referer': process.env.WEB_ORIGIN || 'http://localhost:3000',
        'X-Title': 'Twiggy Genie',
      },
    });
    return {
      provider: 'openrouter',
      modelId,
      model: openrouter(modelId),
      inputCostPer1M: 0.15,
      outputCostPer1M: 0.6,
    };
  };

  if (requestedProvider === 'google') return pickGoogle();
  if (requestedProvider === 'openai') return pickOpenAI();
  if (requestedProvider === 'groq') return pickGroq();
  if (requestedProvider === 'openrouter') return pickOpenRouter();

  // Auto mode: pick first configured provider
  return pickGoogle() ?? pickOpenAI() ?? pickGroq() ?? pickOpenRouter();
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
