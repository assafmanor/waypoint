// **How an enrichment value reads** — the display answer for what the pipe delivers (ADR-0167).
//
// One of them now: the summary, which needs a language chosen and marked (§5). Its old
// companion, `placeCredit`, moved to `@waypoint/shared` (ADR-0219 §6) — the reader composed a
// second one server-side and the two disagreed about which end the photographer went, so the
// line is composed once, where both sides can reach it.
//
// The resolution itself is `@waypoint/shared`'s (`resolveTextVariant` over
// `SUMMARY_LANG_PREFERENCE`) because the variants map and its `he` → `en` fallback are the
// store's shape, not this app's. What lives here is the reader-facing half: the **marker**.
//
// It is not a nicety. Hebrew articles exist for 9 of 27 Tokyo places against 15 of 27 in
// English (ADR-0166 §11.5), so **most places that get a summary at all show English in a
// Hebrew RTL app** — and unmarked, that reads as a defect rather than as a fact about
// Wikipedia. One word in the row's existing tag grammar is what keeps it honest.
import {
  SUMMARY_LANG_PREFERENCE,
  resolveTextVariant,
  type AiSummary,
  type DeliveredEnrichmentFields,
  type Place,
} from '@waypoint/shared';
import { t } from '../i18n/he';

/** The prose to render, plus the one word that names its language when it is not ours. */
export interface PlaceSummary {
  text: string;
  /** The variant's own language, for `lang` on the element that holds the prose. */
  lang: string;
  /** `באנגלית`, or absent when the summary is already Hebrew. */
  marker?: string;
  /** **Written by somebody's AI assistant** (ADR-0166 §25), with the pages it gave. Present means
   *  the block has to say so, wherever it is drawn. */
  ai?: { sources: { url: string; site: string }[] };
}

/**
 * The summary for a place, or `undefined` when there is nothing to show — which is the
 * common case (ADR-0166 §11.3) and renders as nothing at all, per ADR-0109 §7.
 *
 * The marker is looked up rather than derived: a language we have no Hebrew word for gets
 * **no marker instead of an invented one**, and the pipe cannot produce one today (the
 * providers fetch `he` then `en`). If a third language ever arrives, the fix is a word in
 * `i18n/he.ts`, not a code change here.
 *
 * What an assistant wrote is the last resort, so a Wikipedia summary that turns up later wins.
 */
export function placeSummary(
  fields?: DeliveredEnrichmentFields,
  place?: Pick<Place, 'aiSummary'>,
): PlaceSummary | undefined {
  const variant = fields?.summary && resolveTextVariant(fields.summary, SUMMARY_LANG_PREFERENCE);
  if (!variant) return place?.aiSummary ? writtenByAi(place.aiSummary) : undefined;
  return {
    text: variant.value,
    lang: variant.lang,
    marker: t.map.know.langMarker[variant.lang],
  };
}

/** A page is named by its address, never by words the assistant chose for it. */
const writtenByAi = ({ text, lang, sources }: AiSummary): PlaceSummary => ({
  text,
  lang,
  marker: t.map.know.langMarker[lang],
  ai: {
    sources: sources.map((url) => ({ url, site: new URL(url).hostname.replace(/^www\./, '') })),
  },
});
