/**
 * Small client for the hosted XFeedAPI MCP endpoint (https://mcp.xfeedapi.com/mcp).
 * The CLI and the stdio server share it, so both see the same tools and errors.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const XFEEDAPI_ORIGIN = 'https://xfeedapi.com'
export const DEFAULT_MCP_URL = 'https://mcp.xfeedapi.com/mcp'
export const REMOTE_PROTOCOL_VERSION = '2025-03-26'
export const SIGN_UP_URL = `${XFEEDAPI_ORIGIN}/sign-up`
export const PRICING_URL = `${XFEEDAPI_ORIGIN}/pricing`
export const DOCS_URL = `${XFEEDAPI_ORIGIN}/docs/hosted-mcp`

/**
 * The 8 read-only tools exposed by the hosted server. The proxy always serves the live
 * hosted `tools/list`; this list is the parity contract checked by `npm run parity`.
 */
export const TOOL_NAMES = [
  'get_user_profile',
  'get_user_tweets',
  'search_tweets',
  'get_tweets_by_ids',
  'get_tweet_replies',
  'get_user_followers',
  'get_trends',
  'get_list_tweets',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

function packageVersion(): string {
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
  if (typeof parsed.version !== 'string' || parsed.version.length === 0) {
    throw new Error(`Missing version in ${path}`)
  }
  return parsed.version
}

/** npm package version. */
export const VERSION = packageVersion()

export type ToolDefinition = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export type ToolContent = { type: 'text'; text: string }

export type ToolResult = {
  content: ToolContent[]
  isError: boolean
}

export type ClientOptions = {
  apiKey?: string
  endpoint?: string
  fetch?: typeof fetch
  userAgent?: string
}

export class XFeedApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'XFeedApiError'
  }
}

export function missingKeyMessage(): string {
  return [
    'XFEEDAPI_API_KEY is not set, so this tool cannot call XFeedAPI.',
    `Create an xf_ API key at ${SIGN_UP_URL} (the free trial needs no credit card).`,
    `Setup guide: ${DOCS_URL}`,
  ].join('\n')
}

/** Extra guidance for error codes returned by the XFeedAPI gateway. */
export function hintForErrorCode(code: string): string | null {
  switch (code) {
    case 'unauthorized':
    case 'jsonrpc_-32001':
      return `The API key was missing or rejected. Create or rotate an xf_ key at ${SIGN_UP_URL}.`
    case 'rate_limit_exceeded':
    case 'rate_limited':
      return 'Rate limit reached. Wait for the Retry-After interval, then retry once. Do not retry in a loop.'
    case 'trial_expired':
    case 'trial_cursor_restricted':
    case 'search_ineligible':
      return `This call needs a paid credit pack: ${PRICING_URL}`
    case 'account_suspended':
      return `The account is suspended. Contact support via ${XFEEDAPI_ORIGIN}/about.`
    case 'service_unavailable':
    case 'upstream_unavailable':
    case 'upstream_timeout':
      return 'The data service is temporarily unavailable. Errors cost 0 credits; retry later.'
    default:
      return null
  }
}

/** Reads `code` from a JSON tool payload, if the payload is a gateway error. */
export function errorCodeOf(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { code?: unknown; error?: { code?: unknown } }
    if (typeof parsed?.code === 'string') return parsed.code
    return typeof parsed?.error?.code === 'string' ? parsed.error.code : null
  } catch {
    return null
  }
}

function parseRpcBody(text: string, contentType: string): unknown {
  if (contentType.includes('text/event-stream')) {
    const data = text
      .split(/\r?\n/u)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('')
    return JSON.parse(data)
  }
  return JSON.parse(text)
}

export class XFeedApiClient {
  readonly endpoint: string
  readonly hasApiKey: boolean
  readonly #apiKey: string | undefined
  readonly #fetch: typeof fetch
  readonly #userAgent: string
  #nextId = 1
  #tools: ToolDefinition[] | null = null

  constructor(options: ClientOptions = {}) {
    const key = options.apiKey?.trim()
    this.#apiKey = key ? key : undefined
    this.hasApiKey = Boolean(this.#apiKey)
    this.endpoint = options.endpoint?.trim() || DEFAULT_MCP_URL
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#userAgent = options.userAgent ?? `xfeedapi-mcp/${VERSION}`
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env, extra: Omit<ClientOptions, 'apiKey' | 'endpoint'> = {}) {
    return new XFeedApiClient({
      ...extra,
      apiKey: env.XFEEDAPI_API_KEY,
      endpoint: env.XFEEDAPI_MCP_URL,
    })
  }

  async rpc(method: string, params?: Record<string, unknown>, withKey = this.hasApiKey): Promise<unknown> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': REMOTE_PROTOCOL_VERSION,
      'User-Agent': this.#userAgent,
    }
    if (withKey && this.#apiKey) headers.Authorization = `Bearer ${this.#apiKey}`
    const id = this.#nextId++
    let response: Response
    try {
      response = await this.#fetch(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      })
    } catch (error) {
      throw new XFeedApiError(
        `Could not reach ${this.endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        'network_error',
      )
    }
    const text = await response.text()
    let body: { result?: unknown; error?: { code?: unknown; message?: unknown } }
    try {
      body = parseRpcBody(text, response.headers.get('content-type') ?? '') as typeof body
    } catch {
      throw new XFeedApiError(`Unexpected response from ${this.endpoint} (HTTP ${response.status}).`, 'bad_response', response.status)
    }
    if (body?.error) {
      throw new XFeedApiError(
        String(body.error.message ?? `HTTP ${response.status}`),
        `jsonrpc_${String(body.error.code)}`,
        response.status,
      )
    }
    if (!response.ok) {
      throw new XFeedApiError(`HTTP ${response.status} from ${this.endpoint}`, 'http_error', response.status)
    }
    return body?.result
  }

  /** Tool definitions straight from the hosted server, so they never drift. Discovery needs no key. */
  async listTools(): Promise<ToolDefinition[]> {
    if (this.#tools) return this.#tools
    const result = (await this.rpc('tools/list', undefined, false)) as { tools?: ToolDefinition[] }
    if (!Array.isArray(result?.tools)) throw new XFeedApiError('tools/list returned no tools.', 'bad_response')
    this.#tools = result.tools
    return this.#tools
  }

  /** Calls a hosted tool. Never throws for API errors: they come back as `isError` results with a hint. */
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    if (!this.hasApiKey) {
      return { content: [{ type: 'text', text: missingKeyMessage() }], isError: true }
    }
    let result: ToolResult
    try {
      result = (await this.rpc('tools/call', { name, arguments: args })) as ToolResult
    } catch (error) {
      const code = error instanceof XFeedApiError ? error.code : 'internal_error'
      const message = error instanceof Error ? error.message : String(error)
      const hint = hintForErrorCode(code)
      return { content: [{ type: 'text', text: hint ? `${message}\n${hint}` : message }], isError: true }
    }
    const content = Array.isArray(result?.content) ? result.content : []
    if (result?.isError) {
      const code = content[0] ? errorCodeOf(content[0].text) : null
      const hint = code ? hintForErrorCode(code) : null
      if (hint) return { content: [...content, { type: 'text', text: hint }], isError: true }
    }
    return { content, isError: Boolean(result?.isError) }
  }

  /** Calls a tool and parses its JSON payload. Throws XFeedApiError on tool errors. */
  async callJson<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await this.callTool(name, args)
    const text = result.content.map((item) => item.text).join('\n')
    if (result.isError) {
      throw new XFeedApiError(text, errorCodeOf(result.content[0]?.text ?? '') ?? (this.hasApiKey ? 'tool_error' : 'missing_api_key'))
    }
    return JSON.parse(result.content[0]?.text ?? 'null') as T
  }
}
