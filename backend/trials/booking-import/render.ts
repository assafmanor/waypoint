import { chromium } from 'playwright-core';
import type { AiPart } from '../../src/ai/ai-provider';
import type { Case } from './cases';

const STYLE = `body{margin:0;padding:28px;font:15px/1.5 'DejaVu Sans',sans-serif;color:#223;background:#fff}
table{border-collapse:collapse;margin:12px 0}td{border:1px solid #bbb;padding:6px 10px}.big{font-size:24px;font-weight:700}`;

/** A page on a table, taken by hand: tilted, dim, slightly soft. */
const PHOTO = `html{background:#7a6a58}body{width:560px;margin:60px auto;transform:perspective(1400px) rotateX(7deg) rotateZ(-4deg);filter:blur(.6px) brightness(.82) contrast(.85);box-shadow:0 8px 40px #0008}`;

export async function renderAll(cases: Case[]): Promise<Map<Case, AiPart>> {
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : { channel: 'chrome' },
  );
  const files = new Map<Case, AiPart>();
  for (const one of cases) {
    if (one.as === 'text') {
      files.set(one, { text: one.content });
      continue;
    }
    const width = one.as === 'screenshot' ? 390 : 760;
    const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 2 });
    const style = STYLE + (one.as === 'photo' ? PHOTO : '');
    await page.setContent(
      `<html dir="${one.rtl ? 'rtl' : 'ltr'}"><meta charset="utf-8"><style>${style}</style><body>${one.content}</body></html>`,
    );
    const [mimeType, bytes] =
      one.as === 'pdf'
        ? ['application/pdf', await page.pdf({ format: 'A4', printBackground: true })]
        : ['image/jpeg', await page.screenshot({ type: 'jpeg', quality: one.as === 'photo' ? 60 : 85 })]; // prettier-ignore
    files.set(one, { mimeType, base64: bytes.toString('base64') });
    await page.close();
  }
  await browser.close();
  return files;
}
