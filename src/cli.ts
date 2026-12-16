import { SIGN_UP_URL, VERSION, XFeedApiClient, XFeedApiError } from './client.js'
import { summarize } from './format.js'

const HELP = `xfeedapi ${VERSION} — public X (Twitter) data from the terminal via XFeedAPI

Usage
  xfeedapi profile <handle>                 get_user_profile
  xfeedapi tweets <handle> [--replies]      get_user_tweets
  xfeedapi search <query…> [--top]          search_tweets (Latest by default)
  xfeedapi lookup <id,id,…>                 get_tweets_by_ids (up to 50 IDs)
  xfeedapi replies <tweetId> [--sort Likes] get_tweet_replies (Recency|Relevance|Latest|Likes)
  xfeedapi followers <handle> [--page-size 100]
                                            get_user_followers
  xfeedapi trends [--tab news]              get_trends (trending|news|sports|entertainment)
  xfeedapi list <listId>                    get_list_tweets
  xfeedapi tools                            List the hosted MCP tools (no key needed)

Options
  --cursor <cursor>   Continue from next_cursor of the previous page
  --fresh             Bypass the gateway cache (cached hits cost 50%)
  --json              Print the raw API JSON
  --help              Show this help
  --version           Show the package version

Environment
  XFEEDAPI_API_KEY   xf_ API key from ${SIGN_UP_URL}. The CLI never stores the key.
  XFEEDAPI_MCP_URL   Override the hosted MCP endpoint (default https://mcp.xfeedapi.com/mcp).`

type Out = { stdout: (text: string) => void; stderr: (text: string) => void }

const defaultOut: Out = {
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
}

const VALUE_FLAGS = ['--cursor', '--sort', '--tab', '--page-size']

function parseArgs(argv: string[]) {
  const flags = new Set<string>()
  const values = new Map<string, string>()
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg : arg.slice(0, eq)
    if (VALUE_FLAGS.includes(name)) {
      const value = eq === -1 ? argv[i + 1] : arg.slice(eq + 1)
      if (eq === -1 && value && !value.startsWith('--')) i++
      if (value && !value.startsWith('--')) values.set(name, value)
      continue
    }
    if (eq === -1) flags.add(name)
  }
  return { flags, values, positional }
}

const handle = (raw: string | undefined) => (raw ?? '').trim().replace(/^@/u, '')

type Call = { tool: string; args: Record<string, unknown> } | { usage: string }

function buildCall(command: string, rest: string[], flags: Set<string>, values: Map<string, string>): Call {
  const first = rest[0]
  switch (command) {
    case 'profile':
      return first ? { tool: 'get_user_profile', args: { userName: handle(first) } } : { usage: 'xfeedapi profile <handle>' }
    case 'tweets':
      return first
        ? { tool: 'get_user_tweets', args: { userName: handle(first), ...(flags.has('--replies') ? { includeReplies: true } : {}) } }
        : { usage: 'xfeedapi tweets <handle> [--replies]' }
    case 'search': {
      const query = rest.join(' ').trim()
      return query
        ? { tool: 'search_tweets', args: { query, queryType: flags.has('--top') ? 'Top' : 'Latest' } }
        : { usage: 'xfeedapi search <query…> [--top]' }
    }
    case 'lookup': {
      const ids = rest
        .join(',')
        .split(/[\s,]+/u)
        .filter(Boolean)
      if (ids.length === 0) return { usage: 'xfeedapi lookup <id,id,…>' }
      if (ids.length > 50) return { usage: `xfeedapi lookup accepts up to 50 IDs per call (received ${ids.length})` }
      return { tool: 'get_tweets_by_ids', args: { tweet_ids: ids.join(',') } }
    }
    case 'replies': {
      const sort = values.get('--sort')
      return first
        ? { tool: 'get_tweet_replies', args: { tweetId: first, ...(sort ? { queryType: sort } : {}) } }
        : { usage: 'xfeedapi replies <tweetId> [--sort Recency|Relevance|Latest|Likes]' }
    }
    case 'followers': {
      const pageSize = values.get('--page-size')
      return first
        ? { tool: 'get_user_followers', args: { userName: handle(first), ...(pageSize ? { pageSize: Number(pageSize) } : {}) } }
        : { usage: 'xfeedapi followers <handle> [--page-size 1-100]' }
    }
    case 'trends': {
      const tab = values.get('--tab')
      return { tool: 'get_trends', args: tab ? { tab } : {} }
    }
    case 'list':
      return first ? { tool: 'get_list_tweets', args: { listId: first } } : { usage: 'xfeedapi list <listId>' }
    default:
      return { usage: `Unknown command: ${command}. Run xfeedapi --help.` }
  }
}

export async function runCli(argv: string[], client: XFeedApiClient = XFeedApiClient.fromEnv(), out: Out = defaultOut): Promise<number> {
  const { flags, values, positional } = parseArgs(argv)
  const json = flags.has('--json')

  if (flags.has('--version')) {
    out.stdout(VERSION)
    return 0
  }
  const [command, ...rest] = positional
  if (flags.has('--help') || !command) {
    out.stdout(HELP)
    return command || flags.has('--help') ? 0 : 1
  }

  try {
    if (command === 'tools') {
      const tools = await client.listTools()
      out.stdout(
        json
          ? JSON.stringify(tools, null, 2)
          : tools.map((tool) => `${tool.name.padEnd(20)}${(tool.description ?? '').split('. ')[0]}`).join('\n'),
      )
      return 0
    }
    const call = buildCall(command, rest, flags, values)
    if ('usage' in call) {
      out.stderr(`Usage: ${call.usage}`)
      return 1
    }
    const cursor = values.get('--cursor')
    const args = { ...call.args, ...(cursor ? { cursor } : {}), ...(flags.has('--fresh') ? { fresh: true } : {}) }
    const body = await client.callJson(call.tool, args)
    out.stdout(json ? JSON.stringify(body, null, 2) : summarize(call.tool, body))
    return 0
  } catch (error) {
    if (error instanceof XFeedApiError) {
      out.stderr(error.message)
      return error.code === 'missing_api_key' ? 2 : 1
    }
    throw error
  }
}
