import { describe, expect, it } from 'vitest';
import { evaluateReadiness, loadConfig, type Store } from '@searchkeep/core';
import { handleMcpRequest, TOOL_NAMES } from '../src/index.js';

const store = new Proxy({} as Store, {
  get(_t, prop) {
    if (prop === 'coverage') return async () => [];
    if (prop === 'listSyncRuns') return async () => [];
    return async () => {
      throw new Error(`unexpected store call ${String(prop)}`);
    };
  },
});

function deps(extra: Record<string, string> = {}) {
  const config = loadConfig({ SITES: JSON.stringify([{ id: 'acme', domain: 'acme.com' }]), ...extra });
  return {
    ctx: { store, config, clients: {} },
    readiness: async () =>
      evaluateReadiness({
        configured: true,
        identityOk: true,
        inspection: { appFound: true, managedOAuthEnabled: true, broadPolicyReasons: [] },
      }),
  };
}

async function rpc(body: unknown, d = deps()) {
  const res = await handleMcpRequest(
    new Request('https://sk.example.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify(body),
    }),
    d,
  );
  return { status: res.status, json: (await res.json()) as any };
}

describe('mcp', () => {
  it('initializes statelessly', async () => {
    const { status, json } = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    expect(status).toBe(200);
    expect(json.result.serverInfo.name).toBe('searchkeep');
  });

  it('lists read-only tools and hides the write tools by default', async () => {
    const { json } = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const names = json.result.tools.map((t: any) => t.name);
    expect(names).toEqual(TOOL_NAMES.filter((n) => n !== 'submit_sitemap' && n !== 'reply_review'));
    for (const t of json.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it('exposes submit_sitemap when writes are enabled', async () => {
    const { json } = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }, deps({ ENABLE_WRITES: 'true' }));
    const tool = json.result.tools.find((t: any) => t.name === 'submit_sitemap');
    expect(tool.annotations.readOnlyHint).toBe(false);
    const reply = json.result.tools.find((t: any) => t.name === 'reply_review');
    expect(reply.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false });
    expect(reply.description).toContain('confirmToken');
  });

  it('calls tools and returns errors as tool errors', async () => {
    const { json } = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_sites', arguments: {} } });
    expect(JSON.parse(json.result.content[0].text).sites[0].id).toBe('acme');
    const bad = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'inspect_url', arguments: { url: '/x' } } });
    expect(bad.json.result.isError).toBe(true);
    expect(bad.json.result.content[0].text).toMatch(/not configured/);
  });

  it('validates arguments', async () => {
    const { json } = await rpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'query_performance', arguments: { start: 'yesterday' } },
    });
    expect(json.result?.isError ?? Boolean(json.error)).toBe(true);
  });
});

describe('technical, ai_referrals and site_traffic', () => {
  const vitalsStore = new Proxy({} as Store, {
    get(_t, prop) {
      if (prop === 'queryWebVitals')
        return async () => [
          { page: '/fast', path: '/fast', date: '2026-10-27', lcpP75: 1200, inpP75: 80, clsP75: 0.02, samples: 900 },
          { page: '/slow', path: '/slow', date: '2026-10-27', lcpP75: 4800, inpP75: 250, clsP75: 0.05, samples: 300 },
          { page: '/new', path: '/new', date: '2026-10-27', lcpP75: null, inpP75: null, clsP75: null, samples: 2 },
        ];
      if (prop === 'listCrawlIssues')
        return async () => [
          { url: 'https://acme.com/a', issue: 'HTTP 404', httpCode: 404, detectedAt: '2026-10-20' },
          { url: 'https://acme.com/b', issue: 'HTTP 404', httpCode: 404, detectedAt: '2026-10-21' },
          { url: 'https://acme.com/c', issue: 'Redirect chain', httpCode: 301, detectedAt: null },
        ];
      if (prop === 'queryReferrals')
        return async (q: { groupBy: string[] }) => {
          const counts = { visits: 12, pageViews: 15 };
          if (q.groupBy[0] === 'date') return [{ date: '2026-10-27', ...counts }];
          return [q.groupBy[0] === 'path' ? { path: '/a', ...counts } : { refererHost: 'chatgpt.com', ...counts }];
        };
      if (prop === 'coverage') return async () => [];
      return async () => {
        throw new Error(`unexpected store call ${String(prop)}`);
      };
    },
  });
  const d = () => {
    const base = deps({
      SITES: JSON.stringify([{ id: 'acme', domain: 'acme.com', webAnalyticsSiteTag: 'tag', bingSiteUrl: 'https://acme.com/' }]),
    });
    return { ...base, ctx: { ...base.ctx, store: vitalsStore, now: () => new Date('2026-10-28T12:00:00Z') } };
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const { json } = await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, d());
    expect(json.result.isError).toBeUndefined();
    return JSON.parse(json.result.content[0].text);
  };

  it('rates Core Web Vitals against Google thresholds and groups crawl issues', async () => {
    const out = await call('technical', {});
    expect(out.vitals.range).toEqual({ start: '2026-09-30', end: '2026-10-27' });
    expect(out.vitals).toMatchObject({ pagesMeasured: 3, pagesPassing: 1 });
    expect(out.vitals.summary.lcp).toEqual({ good: 1, needs_improvement: 0, poor: 1 });
    expect(out.vitals.summary.inp).toEqual({ good: 1, needs_improvement: 1, poor: 0 });
    const slow = out.vitals.pages.find((p: any) => p.page === '/slow');
    expect(slow).toMatchObject({ lcpP75Ms: 4800, ratings: { lcp: 'poor', inp: 'needs_improvement', cls: 'good' }, passes: false });
    expect(out.vitals.pages.find((p: any) => p.page === '/new').passes).toBeNull();
    expect(out.crawlIssues).toMatchObject({
      source: 'bing',
      total: 3,
      byIssue: [
        { issue: 'HTTP 404', urls: 2 },
        { issue: 'Redirect chain', urls: 1 },
      ],
    });

    const failing = await call('technical', { failingOnly: true, include: ['vitals'] });
    expect(failing.vitals.pages.map((p: any) => p.page)).toEqual(['/slow']);
    expect(failing.crawlIssues).toBeUndefined();
  });

  it('lists AI assistant referrals per assistant', async () => {
    const out = await call('ai_referrals', { start: '2026-10-01', end: '2026-10-27' });
    expect(out.rows).toEqual([{ refererHost: 'chatgpt.com', visits: 12, pageViews: 15, assistant: 'ChatGPT' }]);
  });

  it('gives all traffic with top pages and referrers', async () => {
    const out = await call('site_traffic', { start: '2026-10-01', end: '2026-10-27' });
    expect(out).toMatchObject({
      totals: { visits: 12, pageViews: 15 },
      previous: null,
      series: [{ date: '2026-10-27', visits: 12 }],
      pages: [{ path: '/a', visits: 12 }],
      referrers: [{ refererHost: 'chatgpt.com', kind: 'ai', assistant: 'ChatGPT' }],
    });
  });
});
