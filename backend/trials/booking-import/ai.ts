import { parseAnswer, postJson, type AiPart, type AiProvider } from '../../src/ai/ai-provider';

/** The providers that were compared but not chosen. Gemini's adapter is the app's own. */
const isText = (part: AiPart): part is { text: string } => 'text' in part;

/** A run asks many at once, so it waits out a rate limit that a person would not. */
export const TRIAL_RETRIES = 5;

export const anthropic = (key: string, base = 'https://api.anthropic.com'): AiProvider => ({
  async ask(model, request, signal) {
    const answer = await postJson<{
      content: { type: string; text?: string }[];
      stop_reason: string;
      usage: { input_tokens: number; output_tokens: number };
    }>(
      `${base}/v1/messages`,
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      {
        model,
        max_tokens: request.maxOutputTokens,
        system: request.instructions,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: request.schema } },
        messages: [
          {
            role: 'user',
            content: request.parts.map((part) =>
              isText(part)
                ? { type: 'text', text: part.text }
                : {
                    type: part.mimeType === 'application/pdf' ? 'document' : 'image',
                    source: { type: 'base64', media_type: part.mimeType, data: part.base64 },
                  },
            ),
          },
        ],
      },
      signal,
      TRIAL_RETRIES,
    );
    return parseAnswer(
      answer.content.find((block) => block.type === 'text')?.text,
      answer.stop_reason,
      { input: answer.usage.input_tokens, output: answer.usage.output_tokens },
    );
  },
});

export const openai = (key: string, base = 'https://api.openai.com'): AiProvider => ({
  async ask(model, request, signal) {
    const answer = await postJson<{
      status: string;
      output: { type: string; content?: { type: string; text?: string }[] }[];
      usage: { input_tokens: number; output_tokens: number };
    }>(
      `${base}/v1/responses`,
      { authorization: `Bearer ${key}` },
      {
        model,
        store: false,
        max_output_tokens: request.maxOutputTokens,
        reasoning: { effort: 'low' },
        instructions: request.instructions,
        text: {
          format: { type: 'json_schema', name: 'answer', strict: true, schema: request.schema },
        },
        input: [
          {
            role: 'user',
            content: request.parts.map((part) => {
              if (isText(part)) return { type: 'input_text', text: part.text };
              const data = `data:${part.mimeType};base64,${part.base64}`;
              return part.mimeType === 'application/pdf'
                ? { type: 'input_file', filename: 'confirmation.pdf', file_data: data }
                : { type: 'input_image', image_url: data };
            }),
          },
        ],
      },
      signal,
      TRIAL_RETRIES,
    );
    const said = answer.output.find((item) => item.type === 'message')?.content;
    return parseAnswer(said?.find((part) => part.type === 'output_text')?.text, answer.status, {
      input: answer.usage.input_tokens,
      output: answer.usage.output_tokens,
    });
  },
});
