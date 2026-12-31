import { findSite, SearchkeepError } from '../config.js';
import { aiReferrerName } from '../crawlers.js';
import { previousPeriod } from '../dates.js';
import type { DateRange, IsoDate, SiteConfig } from '../types.js';
import { onSiteDomain } from '../url.js';
import { cutNote, MAX_SERIES_ROWS, resolve, type AnalysisContext, type CommonParams } from './common.js';

export type SiteTrafficParams = Omit<CommonParams, 'source' | 'searchType' | 'brand'>;

export interface TrafficCounts {
  visits: number;
  pageViews: number;
}

/** `direct`: no referrer. `own`: the site's domain or a subdomain. `ai`: a known AI assistant. */
export type ReferrerKind = 'direct' | 'own' | 'ai' | 'other';

function referrerKind(host: string, site: SiteConfig): ReferrerKind {
  if (!host) return 'direct';
  if (aiReferrerName(host)) return 'ai';
  return onSiteDomain(`https://${host}/`, site.domain) ? 'own' : 'other';
}

/**
 * All traffic of a site from Cloudflare Web Analytics: visits and page views per day (with the
 * previous period), per page and per referrer host. The window ends on the newest Web Analytics day
 * and never starts before the first one, so days before the data began do not read as zero traffic.
 */
export async function siteTraffic(ctx: AnalysisContext, p: SiteTrafficParams) {
  const site = findSite(ctx.config, p.site);
  if (!site.webAnalyticsSiteTag) throw new SearchkeepError('not_configured', 'webAnalyticsSiteTag is not set for this site.');
  const stored = (await ctx.store.coverage(site.id)).find((c) => c.dataset === 'web_analytics');
  const first = stored?.firstDate ?? null;
  const end = p.end ?? stored?.lastDate ?? undefined;
  const r = await resolve(ctx, { ...p, source: 'gsc', searchType: 'web', brand: 'all', ...(end ? { end } : {}) }, { limit: 50 });
  const range: DateRange = first && first > r.range.start && first <= r.range.end ? { start: first, end: r.range.end } : r.range;
  const before = previousPeriod(range);
  // Only a previous period that is stored in full is worth comparing with.
  const previousRange = first && first <= before.start ? before : null;

  const siteId = site.id;
  const [days, pageRows, referrerRows] = await Promise.all([
    ctx.store.queryReferrals({
      siteId,
      range: { start: previousRange?.start ?? range.start, end: range.end },
      groupBy: ['date'],
      limit: 2 * MAX_SERIES_ROWS,
    }),
    // One row more than returned, to tell whether the limit cut anything.
    ctx.store.queryReferrals({ siteId, range, groupBy: ['path'], limit: r.limit + 1 }),
    ctx.store.queryReferrals({ siteId, range, groupBy: ['refererHost'], limit: r.limit + 1 }),
  ]);
  const inRange = (date: IsoDate | undefined, x: DateRange) => date !== undefined && date >= x.start && date <= x.end;
  const sum = (x: DateRange): TrafficCounts =>
    days
      .filter((d) => inRange(d.date, x))
      .reduce((t, d) => ({ visits: t.visits + d.visits, pageViews: t.pageViews + d.pageViews }), { visits: 0, pageViews: 0 });
  // Clicks inside the site arrive with its own host as the referrer and are not visits.
  const referrers = referrerRows.filter((x) => x.visits > 0);

  const notes: string[] = [];
  if (pageRows.length > r.limit) notes.push(`pages: ${cutNote(r.limit)}`);
  if (referrers.length > r.limit) notes.push(`referrers: ${cutNote(r.limit)}`);
  if (!first) notes.push('No Web Analytics data is stored yet. It arrives with the next syncs once the site has visits.');
  notes.push(
    'A visit is a page load that came from another site or from no referrer; clicks from page to page add page views only. Referrers count visits.',
    'Cloudflare Web Analytics measures in the browser and leaves bots out. Visitors who block scripts are missing, and on busy sites the numbers are estimates from a sample.',
  );
  return {
    site: siteId,
    range,
    /** The period before, of the same length; null when it is not stored in full. */
    previousRange,
    totals: sum(range),
    previous: previousRange ? sum(previousRange) : null,
    /** Per day, oldest first, from the start of the previous period; days without traffic are left out. */
    series: days,
    pages: pageRows.slice(0, r.limit),
    referrers: referrers.slice(0, r.limit).map((x) => {
      const refererHost = x.refererHost ?? '';
      const assistant = aiReferrerName(refererHost);
      return { ...x, refererHost, kind: referrerKind(refererHost, site), ...(assistant ? { assistant } : {}) };
    }),
    notes,
  };
}
