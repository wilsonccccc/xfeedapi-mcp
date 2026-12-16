// Checks that the package, the skills, the hosted /mcp tools/list and the public
// server card all name the same 8 tools. Needs network; no API key.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { TOOL_NAMES } = await import(join(root, 'dist', 'client.js'))
const expected = [...TOOL_NAMES].sort()

async function rpcToolNames(url) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-03-26' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  const body = await res.json()
  return body.result.tools.map((tool) => tool.name).sort()
}

async function cardToolNames(url) {
  const res = await fetch(url)
  const body = await res.json()
  return body.tools.map((tool) => tool.name).sort()
}

const sources = {
  'https://mcp.xfeedapi.com/mcp tools/list': await rpcToolNames('https://mcp.xfeedapi.com/mcp'),
  'https://xfeedapi.com/mcp tools/list': await rpcToolNames('https://xfeedapi.com/mcp'),
  'https://xfeedapi.com/.well-known/mcp/server-card.json': await cardToolNames('https://xfeedapi.com/.well-known/mcp/server-card.json'),
}

let failed = false
for (const [label, names] of Object.entries(sources)) {
  const same = names.length === expected.length && names.every((name, i) => name === expected[i])
  console.log(`${same ? 'ok  ' : 'FAIL'} ${label}: ${names.join(', ')}`)
  if (!same) failed = true
}

const IGNORED_IDENTIFIERS = new Set(['search_ineligible'])

for (const file of ['README.md', 'skills/x-timeline-search/SKILL.md', 'skills/x-profile-followers-audit/SKILL.md']) {
  const text = readFileSync(join(root, file), 'utf8')
  const mentioned = new Set(text.match(/\b(get|search)_[a-z_]+\b/g) ?? [])
  const unknown = [...mentioned].filter((name) => !expected.includes(name) && !IGNORED_IDENTIFIERS.has(name))
  console.log(`${unknown.length === 0 ? 'ok  ' : 'FAIL'} ${file}${unknown.length ? `: unknown tool names ${unknown.join(', ')}` : ''}`)
  if (unknown.length) failed = true
}

if (failed) process.exit(1)
