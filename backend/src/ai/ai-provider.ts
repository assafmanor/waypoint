/** The one shape every AI call takes, whoever answers it. A provider only translates it. */
export type AiPart = { text: string } | { mimeType: string; base64: string };

export interface AiRequest {
  instructions: string;
  parts: AiPart[];
  /** JSON Schema of the answer, from `answerSchema`. */
  schema: object;
  maxOutputTokens: number;
}

export interface AiUsage {
  input: number;
  output: number;
}

export interface AiAnswer {
  json: unknown;
  usage: AiUsage;
}

export interface AiProvider {
  ask(model: string, request: AiRequest, signal: AbortSignal): Promise<AiAnswer>;
}

/** The provider cannot make an answer of this input, so asking again would not help. */
export class UnusableAnswer extends Error {
  constructor(
    message: string,
    readonly usage: AiUsage = { input: 0, output: 0 },
  ) {
    super(message);
  }
}

/** The message is safe to log: a provider's own error text can repeat what it was sent. */
export class ProviderError extends Error {
  constructor(
    readonly status: number,
    /** For the adapter to tell causes apart. Never logged. */
    readonly body: string,
  ) {
    super(`the provider answered ${status}`);
  }
}

const RETRIES = 2;
const FIRST_WAIT_MS = 1000;

/** Posts JSON, and tries again when the refusal is a passing one. */
export async function postJson<T>(
  url: string,
  headers: Record<string, string>,
  body: object,
  signal: AbortSignal,
  retries = RETRIES,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) return (await response.json()) as T;
    const passing = response.status === 429 || response.status >= 500;
    if (!passing || attempt >= retries) {
      throw new ProviderError(response.status, await response.text());
    }
    await response.body?.cancel();
    await new Promise((done) => setTimeout(done, FIRST_WAIT_MS * 2 ** attempt));
    signal.throwIfAborted();
  }
}

export function parseAnswer(
  text: string | undefined,
  why: string | undefined,
  usage: AiUsage,
): AiAnswer {
  try {
    return { json: JSON.parse(text ?? ''), usage };
  } catch {
    throw new UnusableAnswer(why ?? 'not JSON', usage);
  }
}
