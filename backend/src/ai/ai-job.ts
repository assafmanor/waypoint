import { z } from 'zod';
import { DEFAULT_GEMINI_BASE_URL, GEMINI_API_KEY, GEMINI_BASE_URL } from '../common/env';
import type { AiPart, AiProvider } from './ai-provider';
import { gemini } from './gemini';

export interface AiModel {
  name: string;
  /** The environment variable its key is in. Without it, the model's jobs are off. */
  keyName: string;
  provider(key: string): AiProvider;
  /** US dollars per million tokens. */
  price: { input: number; output: number };
}

/** Prices read on 2027-01-02. They only feed the cost record and the monthly limit. */
export const GEMINI_FLASH_LITE: AiModel = {
  name: 'gemini-3.1-flash-lite',
  keyName: GEMINI_API_KEY,
  provider: (key) => gemini(key, process.env[GEMINI_BASE_URL] ?? DEFAULT_GEMINI_BASE_URL),
  price: { input: 0.25, output: 1.5 },
};

/** One thing Travelive asks an AI to do. It has no tools, so text in `parts` that gives orders
 *  has nothing to order. */
export interface AiJob<Input, Answer> {
  model: AiModel;
  /** Per person, per day (UTC). */
  perDay: number;
  maxOutputTokens: number;
  answer: z.ZodType<Answer>;
  ask(input: Input): { instructions: string; parts: AiPart[] };
}

/** A zod schema as the JSON Schema that providers take. An optional text must be
 *  `.nullable()`, and is written as `["string", "null"]` instead of zod's `anyOf`: the one
 *  spelling that Google, Anthropic and OpenAI all document. */
export function answerSchema(answer: z.ZodType): object {
  const { $schema: _, ...schema } = z.toJSONSchema(answer, {
    override: ({ jsonSchema }) => {
      if (!jsonSchema.anyOf) return;
      delete jsonSchema.anyOf;
      jsonSchema.type = ['string', 'null'] as never;
    },
  });
  return schema;
}
