import {
  parseAnswer,
  postJson,
  ProviderError,
  UnusableAnswer,
  type AiProvider,
} from './ai-provider';

interface GeminiAnswer {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  usageMetadata: {
    promptTokenCount: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

/** @param retries the trial waits out a rate limit; a person does not. */
export const gemini = (key: string, base: string, retries?: number): AiProvider => ({
  async ask(model, request, signal) {
    const answer = await postJson<GeminiAnswer>(
      `${base}/v1beta/models/${model}:generateContent`,
      { 'x-goog-api-key': key },
      {
        systemInstruction: { parts: [{ text: request.instructions }] },
        contents: [
          {
            role: 'user',
            parts: request.parts.map((part) =>
              'text' in part
                ? { text: part.text }
                : { inlineData: { mimeType: part.mimeType, data: part.base64 } },
            ),
          },
        ],
        generationConfig: {
          maxOutputTokens: request.maxOutputTokens,
          thinkingConfig: { thinkingLevel: 'medium' },
          responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: request.schema } },
        },
      },
      signal,
      retries,
    ).catch((err: unknown) => {
      // A locked or broken PDF and a wrong key are both a 400, and only the body tells them apart.
      const badInput =
        err instanceof ProviderError && err.status === 400 && !err.body.includes('API_KEY');
      throw badInput ? new UnusableAnswer('input refused') : err;
    });
    const first = answer.candidates?.[0];
    const {
      promptTokenCount,
      candidatesTokenCount = 0,
      thoughtsTokenCount = 0,
    } = answer.usageMetadata;
    return parseAnswer(
      first?.content?.parts?.map((part) => part.text ?? '').join(''),
      first?.finishReason,
      { input: promptTokenCount, output: candidatesTokenCount + thoughtsTokenCount },
    );
  },
});
