/**
 * What a share card says: the picture's words and the text of a post. Pure functions, no DOM;
 * share-canvas.ts draws the result. Everything is built in the browser and nothing is uploaded.
 */
import { compact, int, pctChange, rangeLabel } from './format';
import type { DateRange } from './types';

export const SHARE_URL = 'https://searchkeep.dev';

export interface ShareMetric {
  id: string;
  /** Short name in the metric picker: "Google clicks". */
  label: string;
  /** How the number reads in a sentence: "clicks from Google Search". */
  phrase: string;
  current: number;
  /** null when there is no complete period to compare with. */
  previous: number | null;
  values: Array<number | null>;
  /** The previous period's line, aligned with `values`. */
  previousValues?: Array<number | null>;
}

export interface ShareSubject {
  /** Site domain or app name. */
  name: string;
  /** What to call it when the name is hidden: "My site". */
  anonymous: string;
  range: DateRange;
  metrics: ShareMetric[];
}

export interface SharePrivacy {
  showName: boolean;
  showNumbers: boolean;
}

export interface ShareCopy {
  name: string;
  range: string;
  headline: string;
  phrase: string;
  /** Second line with the absolute numbers; empty when there is nothing to add. */
  detail: string;
  /** The headline is a growth rate, so the previous period's line belongs on the chart. */
  compares: boolean;
  /** The text of a post. */
  text: string;
}

/** Growth against the previous period in percent; null when it did not grow by at least 1%. */
export function growth(m: ShareMetric): number | null {
  if (!m.previous || m.previous <= 0) return null;
  const pct = ((m.current - m.previous) / m.previous) * 100;
  return pct >= 1 ? pct : null;
}

const amount = (n: number) => (n < 1_000_000 ? int(n) : compact(n));

/** The words on the card. Without growth the headline is the total, so the numbers cannot be hidden. */
export function shareCopy(s: ShareSubject, m: ShareMetric, privacy: SharePrivacy): ShareCopy {
  const pct = growth(m);
  const name = privacy.showName ? s.name : s.anonymous;
  const range = rangeLabel(s.range);
  const headline = pct === null ? amount(m.current) : pctChange(pct);
  let detail = '';
  if (pct !== null)
    detail = privacy.showNumbers ? `${amount(m.current)} vs ${amount(m.previous!)} in the previous period` : 'vs the previous period';
  const compared = pct === null ? '' : ' vs the previous period';
  return {
    name,
    range,
    headline,
    phrase: m.phrase,
    detail,
    compares: pct !== null,
    text: `${name}: ${headline} ${m.phrase}${compared} (${range})\n\nTracked with Searchkeep ${SHARE_URL}`,
  };
}

/** Metrics worth a card, in the given order: anything without data is left out. */
export function shareable(metrics: ShareMetric[]): ShareMetric[] {
  return metrics.filter((m) => m.current > 0);
}

/** The metric to open with: the first that grew (metrics come in order of importance), else the first. */
export function defaultMetric(metrics: ShareMetric[]): ShareMetric | undefined {
  return metrics.find((m) => growth(m) !== null) ?? metrics[0];
}

/** Growth worth pointing out: at least 10%, on numbers large enough not to be noise. */
export function highlight(metrics: ShareMetric[]): ShareMetric | undefined {
  return metrics.find((m) => (growth(m) ?? 0) >= 10 && m.current >= 100);
}

/**
 * The previous period's total, or null when stored data starts after that period does: comparing a
 * full period with a partial one would show growth that did not happen. `slack` allows for sources
 * that report whole weeks.
 */
export function comparable(previous: number, previousStart: string, firstDate: string | null | undefined, slack = 0): number | null {
  if (!firstDate) return null;
  const gap = (Date.parse(firstDate) - Date.parse(previousStart)) / 86_400_000;
  return gap > slack ? null : previous;
}

/** Sums long daily series into weeks, counted back from the last day, so the line stays readable. */
export function smooth(values: Array<number | null>, limit = 120): Array<number | null> {
  if (values.length <= limit) return values;
  const out: Array<number | null> = [];
  for (let end = values.length; end >= 7; end -= 7) {
    const week = values.slice(end - 7, end).filter((v): v is number => v !== null);
    out.unshift(week.length ? week.reduce((a, b) => a + b, 0) : null);
  }
  return out;
}

/** X's composer with the text filled in. The person still reviews and sends the post there. */
export function xComposeUrl(text: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
}

/** "searchkeep-example.com-google-clicks.png"; a hidden name stays out of the file name too. */
export function shareFilename(copy: ShareCopy, metric: ShareMetric): string {
  const slug = copy.name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.]+/gu, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return `searchkeep-${slug || 'share'}-${metric.id}.png`;
}
