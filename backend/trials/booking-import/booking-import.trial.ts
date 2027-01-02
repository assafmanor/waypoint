import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { answerSchema } from '../../src/ai/ai-job';
import type { AiProvider } from '../../src/ai/ai-provider';
import { gemini } from '../../src/ai/gemini';
import { readConfirmation, readingSchema } from '../../src/booking-import/read-confirmation';
import { DEFAULT_GEMINI_BASE_URL } from '../../src/common/env';
import { anthropic, openai, TRIAL_RETRIES } from './ai';
import { CASES, TRIP } from './cases';
import { renderAll } from './render';
import { score, type Score } from './score';

const appGemini = (key: string, base = DEFAULT_GEMINI_BASE_URL) => gemini(key, base, TRIAL_RETRIES);

/** USD per million tokens, read from each company's price page on 2027-01-02. */
const MODELS = [
  { model: 'claude-haiku-5-5', key: 'ANTHROPIC_API_KEY', make: anthropic, input: 0.1, output: 0.5 },
  { model: 'gpt-6-luna', key: 'OPENAI_API_KEY', make: openai, input: 0.1, output: 0.5 },
  {
    model: 'gemini-3.1-flash-lite',
    key: 'GEMINI_API_KEY',
    make: appGemini,
    input: 0.25,
    output: 1.5,
  },
  { model: 'claude-sonnet-5-6', key: 'ANTHROPIC_API_KEY', make: anthropic, input: 2, output: 10 },
];
/** To repeat a few cases that are read right only sometimes: part of their names, and how often. */
const ONLY = new RegExp(process.env.TRIAL_ONLY || '.');
const TIMES = Number(process.env.TRIAL_TIMES || 1);
const TIMEOUT_MS = 180_000;
const AT_ONCE = 2;
/** Stops the run long before it could use up a small prepaid amount. */
const MAX_USD = 2;

interface Row extends Score {
  name: string;
  as: string;
  usd: number;
  seconds: number;
  failed?: string;
}

it('reads the confirmations', async () => {
  const cases = CASES.filter((one) => ONLY.test(one.name));
  const files = await renderAll(cases);
  let spent = 0;
  const lines = [
    '| Model | Fully right | Right facts | Wrong | Missing | Failed | Cents each | Slowest |',
    '|---|---|---|---|---|---|---|---|',
  ];
  const details: string[] = [];
  const all: Record<string, Row[]> = {};

  for (const { model, key, make, input, output } of MODELS) {
    const secret = process.env[key];
    if (!secret) {
      lines.push(`| ${model} | no key | | | | | | |`);
      continue;
    }
    const provider: AiProvider = make(secret, process.env.AI_STAND_IN);
    const rows: Row[] = [];
    const queue = Array.from({ length: TIMES }, () => cases).flat();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let one = queue.shift(); one; one = queue.shift()) {
          if (spent > MAX_USD) throw new Error(`stopped at $${spent.toFixed(2)}`);
          const began = Date.now();
          const row: Row = { name: one.name, as: one.as, usd: 0, seconds: 0, right: 0, missing: [], wrong: [] }; // prettier-ignore
          try {
            const answer = await provider.ask(
              model,
              {
                ...readConfirmation.ask({
                  trip: { startDate: TRIP.start, endDate: TRIP.end },
                  confirmation: files.get(one)!,
                }),
                schema: answerSchema(readConfirmation.answer),
                maxOutputTokens: readConfirmation.maxOutputTokens,
              },
              AbortSignal.timeout(TIMEOUT_MS),
            );
            row.usd = (answer.usage.input * input + answer.usage.output * output) / 1e6;
            spent += row.usd;
            Object.assign(row, score(one.truth, readingSchema.parse(answer.json)));
          } catch (error) {
            row.failed = String(error).slice(0, 300);
          }
          row.seconds = (Date.now() - began) / 1000;
          rows.push(row);
        }
      }),
    );
    all[model] = rows;
    const sum = (of: (row: Row) => number) => rows.reduce((total, row) => total + of(row), 0);
    const perfect = rows.filter((r) => !r.failed && !r.wrong.length && !r.missing.length).length;
    lines.push(
      `| ${model} | ${perfect}/${rows.length} | ${sum((r) => r.right)} | ${sum((r) => r.wrong.length)} | ${sum((r) => r.missing.length)} | ${sum((r) => (r.failed ? 1 : 0))} | ${((sum((r) => r.usd) / rows.length) * 100).toFixed(3)} | ${Math.max(...rows.map((r) => r.seconds)).toFixed(1)}s |`, // prettier-ignore
    );
    details.push(`\n### ${model}`);
    for (const row of rows) {
      const notes = [
        ...(row.failed ? [`FAILED ${row.failed}`] : []),
        ...row.wrong.map((w) => `wrong: ${w}`),
        ...row.missing.map((m) => `missing: ${m}`),
      ];
      if (notes.length) details.push(`- ${row.name} (${row.as}): ${notes.join('; ')}`);
    }
  }

  const report = [...lines, ...details, `\nSpent $${spent.toFixed(4)}`].join('\n');
  mkdirSync('trials/out', { recursive: true });
  writeFileSync('trials/out/booking-import.md', report);
  writeFileSync('trials/out/booking-import.json', JSON.stringify(all, null, 2));
  console.log(report);
  expect(Object.keys(all).length, 'no key was given').toBeGreaterThan(0);
  for (const [model, rows] of Object.entries(all)) {
    expect(rows.some((row) => !row.failed), `${model} answered nothing: ${rows[0].failed}`).toBe(true); // prettier-ignore
  }
});
