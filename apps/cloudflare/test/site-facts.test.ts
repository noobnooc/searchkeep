/**
 * The website (apps/site) repeats facts that live in code: the MCP tool list with each tool's
 * read-only flag, and the secrets table. These tests fail when either drifts from the source of
 * truth (packages/mcp and the configuration reference in docs/deploy.md). They compare names and
 * flags only, never wording.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateReadiness, loadConfig, type Store } from '@searchkeep/core';
import { handleMcpRequest, TOOL_NAMES } from '@searchkeep/mcp';
import { SECRETS, TOOLS } from '../../site/src/lib/content.js';

/** Lists the tools the MCP server registers with writes enabled, so every tool is present. */
async function serverTools(): Promise<{ name: string; annotations: { readOnlyHint?: boolean } }[]> {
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
  const json = (await res.json()) as { result: { tools: { name: string; annotations: { readOnlyHint?: boolean } }[] } };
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

  it('names every secret of the deploy runbook, and no other', () => {
    const runbook = deploySecrets();
    expect(runbook.length).toBeGreaterThan(10);
    // A secret may have its own row or be named in a related row's description (the Apple Ads ones share one).
    const mentioned = new Set(SECRETS.flatMap((s) => [s.name, ...(s.description.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? [])]));
    expect(runbook.filter((name) => !mentioned.has(name))).toEqual([]);
    expect(SECRETS.map((s) => s.name).filter((name) => !runbook.includes(name))).toEqual([]);
  });
});
