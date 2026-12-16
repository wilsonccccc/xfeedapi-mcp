/** Plain-text views of XFeedAPI payloads for the CLI. Use --json for the full payload. */
type Obj = Record<string, unknown>

const asObj = (value: unknown): Obj | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
const list = (value: unknown): Obj[] => (Array.isArray(value) ? value.flatMap((item) => (asObj(item) ? [item as Obj] : [])) : [])

export function compactNumber(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${(value / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}B`
  if (abs >= 1e6) return `${(value / 1e6).toFixed(abs >= 1e7 ? 1 : 2)}M`
  if (abs >= 1e3) return `${(value / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`
  return String(Math.round(value))
}

const count = (value: unknown) => {
  const n = num(value)
  return n == null ? '-' : compactNumber(n)
}

function oneLine(text: string | undefined, max = 140): string {
  const flat = (text ?? '').replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function userLine(user: Obj): string {
  const handle = str(user.userName) ?? str(user.screen_name) ?? '?'
  const name = str(user.name)
  return `@${handle}${name ? ` (${name})` : ''}  followers ${count(user.followers)}${user.isBlueVerified ? '  verified' : ''}`
}

function tweetLine(tweet: Obj): string {
  const author = asObj(tweet.author)
  const handle = str(author?.userName) ?? '?'
  const when = str(tweet.createdAt)?.slice(0, 16).replace('T', ' ') ?? '?'
  return [
    `${when}  @${handle}  ♥ ${count(tweet.likeCount)}  ↻ ${count(tweet.retweetCount)}  💬 ${count(tweet.replyCount)}`,
    `  ${oneLine(str(tweet.text))}`,
    str(tweet.url) ? `  ${tweet.url}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n')
}

function pagingLine(body: Obj): string | null {
  const status = str(body.pagination_status)
  const cursor = str(body.next_cursor)
  if (!status && !cursor) return null
  return body.has_more && cursor
    ? `More: --cursor '${cursor}'  (pagination_status ${status ?? '?'})`
    : `pagination_status ${status ?? 'done'}`
}

export function summarize(tool: string, payload: unknown): string {
  const body = asObj(payload) ?? {}
  const data = asObj(body.data)
  const lines: (string | null)[] = []

  if (tool === 'get_user_profile') {
    const user = data ?? {}
    lines.push(userLine(user), `  following ${count(user.following)}  posts ${count(user.statusesCount)}`)
    if (str(user.description)) lines.push(`  ${oneLine(str(user.description), 200)}`)
    if (str(user.url)) lines.push(`  ${user.url}`)
  } else if (tool === 'get_trends') {
    const trends = list(body.trends)
    lines.push(
      ...trends.map((t, i) => `${String(num(t.rank) ?? i + 1).padStart(2)}. ${str(t.name) ?? '?'}  ${str(t.postCount) ?? ''}`.trimEnd()),
    )
    if (trends.length === 0) lines.push('No trends returned.')
  } else if (tool === 'get_user_followers') {
    const users = list(body.followers ?? body.users)
    lines.push(...users.map(userLine))
    if (users.length === 0) lines.push('No followers returned.')
    lines.push(pagingLine(body))
  } else {
    const tweets = list(body.tweets ?? data?.tweets)
    lines.push(...tweets.map(tweetLine))
    if (tweets.length === 0) lines.push('No posts returned (empty results are billed $0 under Fair Empty rules).')
    const unavailable = list(body.unavailable)
    if (unavailable.length > 0)
      lines.push(`Unavailable: ${unavailable.map((u) => `${str(u.id) ?? '?'} (${str(u.kind) ?? '?'})`).join(', ')}`)
    lines.push(pagingLine(body))
  }
  lines.push('Data: XFeedAPI (https://xfeedapi.com). Use --json for the full payload.')
  return lines.filter((line): line is string => line !== null).join('\n')
}
