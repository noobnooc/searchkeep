/**
 * The dashboard is installable (PWA): a web app manifest, its icons and a service worker that
 * caches only Vite's hashed bundles. These tests keep the manifest's icons in place and make sure
 * the service worker never answers pages, the API, MCP or Access from a cache.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const dashboard = join(import.meta.dirname, '../../../packages/dashboard');
const read = (path: string) => readFileSync(join(dashboard, path), 'utf8');

describe('dashboard PWA', () => {
  it('links a manifest whose icons exist', () => {
    const html = read('index.html');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />');
    expect(html).toContain('href="/apple-touch-icon.png"');
    expect(existsSync(join(dashboard, 'public/apple-touch-icon.png'))).toBe(true);

    const manifest = JSON.parse(read('public/manifest.webmanifest')) as {
      start_url: string;
      display: string;
      icons: { src: string; sizes: string; purpose: string }[];
    };
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    for (const icon of manifest.icons) expect(existsSync(join(dashboard, 'public', icon.src))).toBe(true);
    const sizes = manifest.icons.map((i) => `${i.sizes} ${i.purpose}`);
    expect(sizes).toEqual(expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']));
  });

  it('caches only hashed bundles in the service worker', async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const store = new Map<string, Response>();
    const cache = {
      match: async (req: Request) => store.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => void store.set(req.url, res),
      keys: async () => [...store.keys()].map((u) => new Request(u)),
      delete: async (req: Request) => store.delete(req.url),
    };
    let fetches = 0;
    const fetchImpl = async (req: Request) => {
      fetches++;
      const res = new Response('bundle', { headers: { 'content-type': 'text/javascript' } });
      Object.defineProperty(res, 'type', { value: 'basic' });
      Object.defineProperty(res, 'url', { value: req.url });
      return res;
    };
    runInNewContext(read('public/sw.js'), {
      self: {
        location: new URL('https://sk.example.com/sw.js'),
        addEventListener: (type: string, fn: (event: unknown) => void) => (listeners[type] = fn),
        skipWaiting: () => undefined,
        clients: { claim: async () => undefined },
      },
      caches: { open: async () => cache, keys: async () => [], delete: async () => true },
      fetch: fetchImpl,
      URL,
      Response,
    });

    const dispatch = async (url: string, method = 'GET') => {
      let answer: Promise<Response> | undefined;
      const pending: Promise<unknown>[] = [];
      listeners.fetch!({
        request: new Request(url, { method }),
        respondWith: (p: Promise<Response>) => (answer = p),
        waitUntil: (p: Promise<unknown>) => pending.push(p),
      });
      const res = await answer;
      await Promise.all(pending);
      return res;
    };

    for (const path of ['/', '/sites/acme', '/api/overview', '/mcp', '/setup', '/cdn-cgi/access/login', '/sw.js', '/manifest.webmanifest'])
      expect(await dispatch(`https://sk.example.com${path}`), path).toBeUndefined();
    expect(await dispatch('https://sk.example.com/api/sync', 'POST')).toBeUndefined();
    expect(await dispatch('https://other.example.com/assets/x.js')).toBeUndefined();

    expect(await (await dispatch('https://sk.example.com/assets/index-abc.js'))!.text()).toBe('bundle');
    expect(await (await dispatch('https://sk.example.com/assets/index-abc.js'))!.text()).toBe('bundle');
    expect(fetches).toBe(1);
  });
});
