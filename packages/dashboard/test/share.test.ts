import { describe, expect, it } from 'vitest';
import {
  comparable,
  defaultMetric,
  growth,
  highlight,
  shareable,
  shareCopy,
  shareFilename,
  smooth,
  xComposeUrl,
  type ShareMetric,
  type ShareSubject,
} from '../src/lib/share';

const metric = (over: Partial<ShareMetric> = {}): ShareMetric => ({
  id: 'google-clicks',
  label: 'Google clicks',
  phrase: 'clicks from Google Search',
  current: 1420,
  previous: 1000,
  values: [1, 2, 3],
  ...over,
});
const subject: ShareSubject = {
  name: 'example.com',
  anonymous: 'My site',
  range: { start: '2026-10-04', end: '2026-10-31' },
  metrics: [metric()],
};
const open = { showName: true, showNumbers: true };

describe('share cards', () => {
  it('leads with growth and credits Searchkeep in the text', () => {
    const c = shareCopy(subject, metric(), open);
    expect(c.headline).toBe('+42.0%');
    expect(c.detail).toBe('1,420 vs 1,000 in the previous period');
    expect(c.compares).toBe(true);
    expect(c.text).toBe(
      'example.com: +42.0% clicks from Google Search vs the previous period (Oct 4 – 31, 2026)\n\nTracked with Searchkeep https://searchkeep.dev',
    );
  });

  it('keeps a hidden name and hidden numbers out of everything that is shared', () => {
    const c = shareCopy(subject, metric(), { showName: false, showNumbers: false });
    const all = JSON.stringify(c) + shareFilename(c, metric());
    expect(all).not.toMatch(/example|1,?420|1,?000/);
    expect(c.name).toBe('My site');
    expect(c.headline).toBe('+42.0%');
  });

  it('shows the total, and claims no growth, when there is none to show', () => {
    for (const previous of [null, 0, 1420, 2000]) {
      const c = shareCopy(subject, metric({ previous }), open);
      expect(c).toMatchObject({ headline: '1,420', detail: '', compares: false });
      expect(c.text).not.toContain('previous');
    }
  });

  it('does not compare with a previous period that is only partly stored', () => {
    expect(comparable(100, '2026-01-01', '2025-06-01')).toBe(100);
    expect(comparable(100, '2026-01-01', '2026-01-01')).toBe(100);
    expect(comparable(100, '2026-01-01', '2026-01-02')).toBeNull();
    expect(comparable(100, '2026-01-01', '2026-01-05', 7)).toBe(100);
    expect(comparable(100, '2026-01-01', null)).toBeNull();
  });

  it('opens with the first metric that grew, and points out only clear growth', () => {
    const flat = metric({ id: 'flat', previous: 1420 });
    const tiny = metric({ id: 'tiny', current: 9, previous: 3 });
    const small = metric({ id: 'small', current: 105, previous: 100 });
    const big = metric({ id: 'big' });
    expect(defaultMetric([flat, small, big])?.id).toBe('small');
    expect(defaultMetric([flat])?.id).toBe('flat');
    expect(highlight([flat, tiny, small])).toBeUndefined();
    expect(highlight([flat, tiny, small, big])?.id).toBe('big');
    expect(shareable([metric({ current: 0 }), big])).toEqual([big]);
    expect(growth(metric({ current: 1005 }))).toBeNull();
  });

  it('sums long series into whole weeks ending on the last day', () => {
    expect(smooth([1, null, 3])).toEqual([1, null, 3]);
    const weeks = smooth(Array.from({ length: 366 }, () => 1));
    expect(weeks).toHaveLength(52);
    expect(new Set(weeks)).toEqual(new Set([7]));
    expect(smooth(Array.from({ length: 140 }, () => null)).every((v) => v === null)).toBe(true);
  });

  it('encodes the post for X and makes a safe file name', () => {
    const c = shareCopy({ ...subject, name: 'My App: 50% / off' }, metric(), open);
    expect(new URL(xComposeUrl(c.text)).searchParams.get('text')).toBe(c.text);
    expect(shareFilename(c, metric())).toBe('searchkeep-my-app-50-off-google-clicks.png');
  });
});
