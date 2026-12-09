import { findSite } from '../config.js';
import { addDays, toIsoDate } from '../dates.js';
import type { IsoDate } from '../types.js';
import { clampLimit, type AnalysisContext } from './common.js';

export type VitalRating = 'good' | 'needs_improvement' | 'poor';
export type VitalMetric = 'lcp' | 'inp' | 'cls';

/** Google's Core Web Vitals thresholds for the 75th percentile (web.dev/articles/vitals). */
export const VITAL_THRESHOLDS: Record<VitalMetric, { good: number; poor: number; unit: 'ms' | '' }> = {
  lcp: { good: 2500, poor: 4000, unit: 'ms' },
  inp: { good: 200, poor: 500, unit: 'ms' },
  cls: { good: 0.1, poor: 0.25, unit: '' },
};

export function rateVital(metric: VitalMetric, value: number | null | undefined): VitalRating | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const t = VITAL_THRESHOLDS[metric];
  return value <= t.good ? 'good' : value <= t.poor ? 'needs_improvement' : 'poor';
}

export interface TechnicalParams {
  site?: string;
  start?: IsoDate;
  end?: IsoDate;
  /** Core Web Vitals window when `start` is omitted. Default 28. */
  days?: number;
  /** Rows returned per list (pages, crawl issues). Default 50. */
  limit?: number;
  /** Which parts to return. Default both. */
  include?: Array<'vitals' | 'crawl_issues'>;
  /** Only pages where at least one metric needs improvement or is poor. */
  failingOnly?: boolean;
}

/** Pages read from the store before rating; the most visited pages come first. */
const MAX_VITALS_PAGES = 500;
const MAX_CRAWL_ISSUES = 500;

/**
 * Technical health of a site: Core Web Vitals per page (Cloudflare Web Analytics, p75 rated against
 * Google's thresholds) and the crawl issues Bing Webmaster Tools reports.
 */
export async function technicalHealth(ctx: AnalysisContext, p: TechnicalParams) {
  const site = findSite(ctx.config, p.site);
  const limit = clampLimit(p.limit, 50);
  const include = p.include && p.include.length > 0 ? p.include : (['vitals', 'crawl_issues'] as const);
  const notes: string[] = [];
  const out: Record<string, unknown> = { site: site.id };

  if (include.includes('vitals')) {
    const now = ctx.now?.() ?? new Date();
    const end = p.end ?? toIsoDate(new Date(now.getTime() - 86_400_000));
    const start = p.start ?? addDays(end, -((p.days ?? 28) - 1));
    const rows = await ctx.store.queryWebVitals(site.id, { start, end }, MAX_VITALS_PAGES);
    const pages = rows.map((r) => {
      const ratings = {
        lcp: rateVital('lcp', r.lcpP75),
        inp: rateVital('inp', r.inpP75),
        cls: rateVital('cls', r.clsP75),
      };
      const rated = Object.values(ratings).filter((x): x is VitalRating => x !== null);
      return {
        page: r.page,
        samples: r.samples,
        lcpP75Ms: r.lcpP75 ?? null,
        inpP75Ms: r.inpP75 ?? null,
        clsP75: r.clsP75 ?? null,
        ratings,
        /** Passes when every measured metric is good, as in Search Console's Core Web Vitals report. */
        passes: rated.length > 0 ? rated.every((x) => x === 'good') : null,
      };
    });
    const summary = Object.fromEntries(
      (Object.keys(VITAL_THRESHOLDS) as VitalMetric[]).map((m) => {
        const counts = { good: 0, needs_improvement: 0, poor: 0 };
        for (const pg of pages) {
          const r = pg.ratings[m];
          if (r) counts[r]++;
        }
        return [m, counts];
      }),
    );
    const listed = p.failingOnly ? pages.filter((x) => x.passes === false) : pages;
    out.vitals = {
      range: { start, end },
      pagesMeasured: pages.length,
      pagesPassing: pages.filter((x) => x.passes === true).length,
      summary,
      thresholds: VITAL_THRESHOLDS,
      pages: listed.slice(0, limit),
    };
    if (!site.webAnalyticsSiteTag)
      notes.push('Web Analytics is not configured for this site (webAnalyticsSiteTag), so there are no Core Web Vitals.');
    notes.push(
      'Core Web Vitals are p75 values from Cloudflare Web Analytics (real visitors), weighted by samples over the window; pages are ordered by samples. A page passes when every measured metric is good.',
    );
    if (rows.length === MAX_VITALS_PAGES) notes.push(`Only the ${MAX_VITALS_PAGES} pages with the most samples were rated.`);
    if (listed.length > limit) notes.push(`${listed.length - limit} more pages were cut; raise limit to see them.`);
  }

  if (include.includes('crawl_issues')) {
    const issues = await ctx.store.listCrawlIssues(site.id, 'bing', MAX_CRAWL_ISSUES);
    const byType = new Map<string, number>();
    for (const i of issues) byType.set(i.issue, (byType.get(i.issue) ?? 0) + 1);
    out.crawlIssues = {
      source: 'bing',
      total: issues.length,
      byIssue: [...byType.entries()].sort((a, b) => b[1] - a[1]).map(([issue, urls]) => ({ issue, urls })),
      issues: issues.slice(0, limit),
    };
    if (!site.bingSiteUrl) notes.push('Bing Webmaster Tools is not configured for this site (bingSiteUrl), so there are no crawl issues.');
    notes.push(
      'Crawl issues are the latest list Bing Webmaster Tools reports (synced weekly). Google has no crawl issues API; use index_coverage.',
    );
    if (issues.length === MAX_CRAWL_ISSUES) notes.push(`Only the first ${MAX_CRAWL_ISSUES} issues (by URL) were read.`);
    if (issues.length > limit) notes.push(`${issues.length - limit} more issues were cut; raise limit to see them.`);
  }

  return { ...out, notes };
}
