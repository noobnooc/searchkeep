/**
 * The website (apps/site) repeats facts that live in code: the MCP tool list with each tool's
 * read-only flag and parameters, the secrets table and the JSON API routes. These tests fail when
 * any of them drifts from the source of truth (packages/mcp, the configuration reference in
 * docs/deploy.md and the Worker's routes in src/index.ts). They compare names, flags and listed
 * values only, never wording. The tool table in docs/mcp.md and the route list and repository map in
 * docs/architecture.md are checked against the code the same way.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateReadiness, loadConfig, type Store } from '@searchkeep/core';
import { handleMcpRequest, TOOL_NAMES } from '@searchkeep/mcp';
import { API_ROUTES, SECRETS, TOOLS } from '../../site/src/lib/content.js';

interface SchemaProperty {
  enum?: unknown[];
  maximum?: number;
  items?: { enum?: unknown[] };
}

interface ServerTool {
  name: string;
  annotations: { readOnlyHint?: boolean };
  inputSchema: { properties?: Record<string, SchemaProperty>; required?: string[] };
}

/** Lists the tools the MCP server registers with writes enabled, so every tool is present. */
async function serverTools(): Promise<ServerTool[]> {
  const store = new Proxy({} as Store, {
    get: () => async () => [],
  });
  const config = loadConfig({ SITES: JSON.stringify([{ id: 'acme', domain: 'acme.com' }]), ENABLE_WRITES: 'true' });
  const res = await handleMcpRequest(
    new Request('https://sk.example.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }),
    {
      ctx: { store, config, clients: {} },
      readiness: async () =>
        evaluateReadiness({
          configured: true,
          identityOk: true,
          inspection: { appFound: true, managedOAuthEnabled: true, broadPolicyReasons: [] },
        }),
    },
  );
  const json = (await res.json()) as { result: { tools: ServerTool[] } };
  return json.result.tools;
}

/** Secret names in the first column of the "Configuration reference" table in docs/deploy.md. */
function deploySecrets(): string[] {
  const md = readFileSync(new URL('../../../docs/deploy.md', import.meta.url), 'utf8');
  const start = md.indexOf('### Configuration reference');
  expect(start, 'docs/deploy.md has a "Configuration reference" section').toBeGreaterThan(-1);
  const names: string[] = [];
  let inTable = false;
  for (const line of md.slice(start).split('\n').slice(1)) {
    if (line.startsWith('|')) inTable = true;
    else if (inTable) break;
    const m = /^\| `([A-Z][A-Z0-9_]*)`/.exec(line);
    if (m?.[1]) names.push(m[1]);
  }
  return names;
}

/** The `/api/*` routes the Worker registers, as "METHOD /path" (dev-only routes left out). */
function workerRoutes(): string[] {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const routes: string[] = [];
  for (const m of src.matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*'(\/api\/[^']*)'/g)) {
    if (m[2]!.startsWith('/api/dev/')) continue;
    routes.push(`${m[1]!.toUpperCase()} ${m[2]}`);
  }
  return routes;
}

/**
 * The `/api/...` paths docs/architecture.md names in its routes section (from "Routes served by the Worker"
 * to the ADR pointer), without query strings. Paths only: the prose groups methods freely.
 */
function docRoutePaths(): string[] {
  const doc = readFileSync(new URL('../../../docs/architecture.md', import.meta.url), 'utf8');
  const start = doc.indexOf('Routes served by the Worker');
  const end = doc.indexOf('The decisions behind this design', start);
  if (start < 0 || end < 0) throw new Error('docs/architecture.md routes section not found');
  const paths = new Set<string>();
  for (const m of doc.slice(start, end).matchAll(/`(?:[A-Z]+ )?(\/api\/[^`?\s]*)[^`]*`/g)) {
    if (m[1] === '/api/*' || m[1]!.startsWith('/api/dev/')) continue;
    paths.add(m[1]!);
  }
  return [...paths];
}

/** A section of a file in docs/, from its heading to the next one of the same level. */
function docSection(file: string, heading: string): string {
  const doc = readFileSync(new URL(`../../../docs/${file}`, import.meta.url), 'utf8');
  const start = doc.indexOf(`\n## ${heading}\n`);
  if (start < 0) throw new Error(`docs/${file} section "${heading}" not found`);
  const end = doc.indexOf('\n## ', start + 1);
  return doc.slice(start, end < 0 ? undefined : end);
}

/** Tool names in the first table of docs/mcp.md. A blank line ends the table, as on GitHub. */
function docTools(): string[] {
  const lines = docSection('mcp.md', 'Tools').split('\n');
  const table = lines.slice(lines.findIndex((l) => l.startsWith('|')));
  const end = table.findIndex((l) => !l.startsWith('|'));
  return table.slice(0, end < 0 ? undefined : end).flatMap((l) => /^\| `([a-z_]+)`/.exec(l)?.[1] ?? []);
}

const sorted = (xs: Iterable<string>) => [...xs].sort();

describe('website facts', () => {
  it('lists exactly the MCP tools the server has', () => {
    expect(sorted(TOOLS.map((t) => t.name))).toEqual(sorted(TOOL_NAMES));
  });

  it('marks the same tools read-only as the server', async () => {
    const tools = await serverTools();
    expect(sorted(tools.map((t) => t.name))).toEqual(sorted(TOOL_NAMES));
    const server = Object.fromEntries(tools.map((t) => [t.name, t.annotations.readOnlyHint === true]));
    const site = Object.fromEntries(TOOLS.map((t) => [t.name, t.readOnly]));
    expect(site).toEqual(server);
  });

  it('lists the same parameters as the server, with the same ones required', async () => {
    const server = Object.fromEntries(
      (await serverTools()).map((t) => {
        const required = new Set(t.inputSchema.required ?? []);
        return [t.name, sorted(Object.keys(t.inputSchema.properties ?? {}).map((p) => (required.has(p) ? `${p} (required)` : p)))];
      }),
    );
    const site = Object.fromEntries(
      TOOLS.map((t) => [t.name, sorted(t.params.map((p) => (p.required ? `${p.name} (required)` : p.name)))]),
    );
    expect(site).toEqual(server);
  });

  it('lists the same values as the server where a parameter type spells them out', async () => {
    const schemas = new Map((await serverTools()).map((t) => [t.name, t.inputSchema.properties ?? {}]));
    const site: Record<string, string[]> = {};
    const server: Record<string, string[]> = {};
    for (const tool of TOOLS) {
      for (const param of tool.params) {
        const values = [...param.type.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
        if (values.length === 0) continue;
        const schema = schemas.get(tool.name)?.[param.name];
        const key = `${tool.name}.${param.name}`;
        site[key] = sorted(values);
        server[key] = sorted((schema?.enum ?? schema?.items?.enum ?? []).map(String));
      }
    }
    expect(Object.keys(site).length).toBeGreaterThan(20);
    expect(site).toEqual(server);
  });

  it('says which tools accept a longer daily series as `limit`', async () => {
    const longSeries = (await serverTools()).filter((t) => (t.inputSchema.properties?.limit?.maximum ?? 0) > 500).map((t) => t.name);
    expect(longSeries.length).toBeGreaterThan(3);
    const site = TOOLS.filter((t) => t.params.some((p) => p.name === 'limit' && /every (?:period|day) of the range/.test(p.description)));
    expect(sorted(site.map((t) => t.name))).toEqual(sorted(longSeries));
  });

  it('names every secret of the deploy runbook, and no other', () => {
    const runbook = deploySecrets();
    expect(runbook.length).toBeGreaterThan(10);
    // A secret may have its own row or be named in a related row's description (the Apple Ads ones share one).
    const mentioned = new Set(SECRETS.flatMap((s) => [s.name, ...(s.description.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? [])]));
    expect(runbook.filter((name) => !mentioned.has(name))).toEqual([]);
    expect(SECRETS.map((s) => s.name).filter((name) => !runbook.includes(name))).toEqual([]);
  });

  it('lists exactly the JSON API routes the Worker serves', () => {
    const worker = workerRoutes();
    expect(worker.length).toBeGreaterThan(30);
    const site = API_ROUTES.map((r) => (/^[A-Z]+ /.test(r.route) ? r.route : `GET ${r.route}`));
    expect(sorted(site)).toEqual(sorted(worker));
  });
});

describe('docs facts', () => {
  it('names exactly the JSON API paths the Worker serves', () => {
    const worker = new Set(workerRoutes().map((r) => r.split(' ')[1]!));
    const documented = docRoutePaths();
    expect(documented.length).toBeGreaterThan(30);
    expect(sorted(documented)).toEqual(sorted(worker));
  });

  it('lists exactly the MCP tools the server has, in one table', () => {
    expect(sorted(docTools())).toEqual(sorted(TOOL_NAMES));
  });

  it('lists every source package in the repository map', () => {
    const packages = readdirSync(new URL('../../../packages/sources/', import.meta.url), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const listed = [...docSection('architecture.md', 'Repository map').matchAll(/^ {2}sources\/([a-z-]+)\/ /gm)].map((m) => m[1]!);
    expect(sorted(listed)).toEqual(sorted(packages));
  });
});
