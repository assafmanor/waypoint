/**
 * The one shape every AI call takes, whoever answers it. A job says what it wants and in which
 * format; a provider only translates. Written here so that it can move into the app unchanged
 * once a provider is chosen.
 */
export type AiPart = { text: string } | { mimeType: string; base64: string };

export interface AiRequest {
  instructions: string;
  parts: AiPart[];
  /** JSON Schema. Every property required and nullable, which all three providers accept. */
  schema: object;
  maxOutputTokens: number;
}

export interface AiAnswer {
  json: unknown;
  usage: { input: number; output: number };
}

export interface AiProvider {
  ask(model: string, request: AiRequest): Promise<AiAnswer>;
}

/** The model answered, but not with something to use. Paid for, and not worth a retry. */
export class UnusableAnswer extends Error {}

const TIMEOUT_MS = 90_000;
const RETRIES = 5;

async function post<T>(url: string, headers: Record<string, string>, body: object): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return (await response.json()) as T;
    const passing = response.status === 429 || response.status >= 500;
    if (!passing || attempt === RETRIES) {
      throw new Error(`${response.status} ${(await response.text()).slice(0, 400)}`);
    }
    await new Promise((done) => setTimeout(done, 2000 * 2 ** attempt));
  }
}

function parse(text: string | undefined, why: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    throw new UnusableAnswer(why ?? 'not JSON');
  }
}

const isText = (part: AiPart): part is { text: string } => 'text' in part;

export const anthropic = (key: string, base = 'https://api.anthropic.com'): AiProvider => ({
  async ask(model, request) {
    const answer = await post<{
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
    );
    return {
      json: parse(answer.content.find((block) => block.type === 'text')?.text, answer.stop_reason),
      usage: { input: answer.usage.input_tokens, output: answer.usage.output_tokens },
    };
  },
});

export const openai = (key: string, base = 'https://api.openai.com'): AiProvider => ({
  async ask(model, request) {
    const answer = await post<{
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
    );
    const said = answer.output.find((item) => item.type === 'message')?.content;
    return {
      json: parse(said?.find((part) => part.type === 'output_text')?.text, answer.status),
      usage: { input: answer.usage.input_tokens, output: answer.usage.output_tokens },
    };
  },
});

export const gemini = (
  key: string,
  base = 'https://generativelanguage.googleapis.com',
): AiProvider => ({
  async ask(model, request) {
    const answer = await post<{
      candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
      usageMetadata: {
        promptTokenCount: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
    }>(
      `${base}/v1beta/models/${model}:generateContent`,
      { 'x-goog-api-key': key },
      {
        systemInstruction: { parts: [{ text: request.instructions }] },
        contents: [
          {
            role: 'user',
            parts: request.parts.map((part) =>
              isText(part)
                ? { text: part.text }
                : { inlineData: { mimeType: part.mimeType, data: part.base64 } },
            ),
          },
        ],
        generationConfig: {
          maxOutputTokens: request.maxOutputTokens,
          thinkingConfig: { thinkingLevel: 'low' },
          responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: request.schema } },
        },
      },
    );
    const first = answer.candidates?.[0];
    const {
      promptTokenCount,
      candidatesTokenCount = 0,
      thoughtsTokenCount = 0,
    } = answer.usageMetadata;
    return {
      json: parse(
        first?.content?.parts?.map((part) => part.text ?? '').join(''),
        first?.finishReason,
      ),
      usage: { input: promptTokenCount, output: candidatesTokenCount + thoughtsTokenCount },
    };
  },
});
