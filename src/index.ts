/**
 * DeepSeek API balance display, node half. Exposes same-origin JSON routes on
 * the browser HTTP carrier and runs the authorized request against
 * api.deepseek.com through the subprocess service (curl). The browser half
 * ships via exports["./client"], discovered through the package.json
 * dsh.client declaration.
 */

import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// Empty type imports carry the webServer/subprocess Context merges.
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-subprocess'

/** The DeepSeek balance endpoint. */
const BALANCE_URL = 'https://api.deepseek.com/user/balance'

/** Rolling usage-history persistence, durable across app restarts. */
const HISTORY_FILE = join(process.env.DSH_HOME ?? process.cwd(), 'dsh-dsb-balance-history.json')

/** Durable API-key storage, durable across app restarts. */
const KEY_FILE = join(process.env.DSH_HOME ?? process.cwd(), 'dsh-dsb-balance-key.json')

/** The .env file the API key is loaded from and written back to. */
const ENV_FILE = join(process.env.DSH_HOME ?? process.cwd(), '.env')

/** Variable name inside the .env file. */
const ENV_VAR = 'DEEPSEEK_API_KEY'

/**
 * Read `DEEPSEEK_API_KEY=...` from a .env file. Returns the raw value (quotes
 * stripped) or null when the file or the variable is absent.
 */
function readEnvKey(file: string): string | null {
  let content: string
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const prefix = `${ENV_VAR}=`
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || !line.startsWith(prefix)) continue
    let value = line.slice(prefix.length).trim()
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1)
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1)
    }
    return value
  }
  return null
}

/**
 * Write (or remove) `DEEPSEEK_API_KEY` in a .env file, preserving every other
 * line and the existing line-ending style. Best-effort: failures are silent.
 */
function writeEnvKey(file: string, key: string | null): void {
  let previous = ''
  try {
    previous = readFileSync(file, 'utf8')
  } catch {
    // File does not exist yet — start from scratch.
  }
  const eol = previous.includes('\r\n') ? '\r\n' : '\n'
  const lines = previous === '' ? [] : previous.split(/\r?\n/)
  const kept = lines.filter((line) => {
    const trimmed = line.trim()
    return trimmed !== '' && !trimmed.startsWith(ENV_VAR + '=') && !trimmed.startsWith(ENV_VAR + ' =')
  })
  if (key !== null) kept.push(`${ENV_VAR}=${key}`)
  try {
    writeFileSync(file, kept.length > 0 ? kept.join(eol) + eol : '', 'utf8')
  } catch {
    // Best-effort: the in-memory key and the key file still hold the value.
  }
}

/** Read the durable saved key; null when absent or malformed. */
function readSavedKey(file: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { key?: unknown }
    if (typeof parsed.key === 'string' && parsed.key !== '') return parsed.key
  } catch {
    // Missing or malformed — treated as no saved key.
  }
  return null
}

/** Persist the key durably; best-effort. */
function writeSavedKey(file: string, key: string): void {
  try {
    writeFileSync(file, JSON.stringify({ key }), 'utf8')
  } catch {
    // Best-effort: the in-memory key still serves this run.
  }
}

/** Remove the durable saved key; best-effort. */
function clearSavedKey(file: string): void {
  try {
    unlinkSync(file)
  } catch {
    // Nothing saved yet — nothing to remove.
  }
}

/** Required services: curl subprocesses and the browser HTTP carrier. */
export const inject = ['subprocess', 'webServer']

/** Read a request body as JSON (null when empty). */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw === '' ? null : JSON.parse(raw))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

/** Write one JSON response. */
function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

/** One balance entry with its granted/topped-up split. */
interface BalanceInfo {
  currency: string
  total: number
  granted: number
  toppedUp: number
}

/** One balance sample in the rolling usage history. */
interface HistorySample {
  at: number
  total: number
  granted: number
  toppedUp: number
}

/** Estimated usage over a covered window for one currency. */
interface UsageEntry {
  currency: string
  coveredMs: number
  consumed: number
}

/** The usage window: the trailing 24 hours. */
const USAGE_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Estimate consumed balance over the trailing window from rolling samples.
 * For every consecutive pair, the spend in that interval is the total
 * decrease plus any topped-up increase (recharge) plus any granted increase
 * (monthly top-up), clamped at zero; the window sum is the usage.
 */
function computeUsage(history: Map<string, HistorySample[]>, now: number): UsageEntry[] {
  const cutoff = now - USAGE_WINDOW_MS
  const entries: UsageEntry[] = []
  for (const [currency, samples] of history) {
    // Keep at most one pre-window anchor plus the in-window samples.
    while (samples.length > 2 && samples[1]!.at < cutoff) samples.shift()
    const anchor = samples[0]!
    const latest = samples[samples.length - 1]!
    let consumed = 0
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]!
      const cur = samples[i]!
      const recharge = Math.max(0, cur.toppedUp - prev.toppedUp)
      const grantedAdd = Math.max(0, cur.granted - prev.granted)
      consumed += Math.max(0, prev.total - cur.total + recharge + grantedAdd)
    }
    entries.push({ currency, coveredMs: latest.at - anchor.at, consumed })
  }
  return entries
}

/** Fetch the balance through curl, returning a JSON-safe result object. */
async function fetchBalance(ctx: Context, apiKey: string): Promise<unknown> {
  let curl: string | null = null
  for (const candidate of ['curl.exe', 'curl']) {
    try {
      curl = await ctx.subprocess.resolveExecutable(candidate)
      break
    } catch {
      curl = null
    }
  }
  if (curl === null) return { status: 'error', message: '未找到 curl 可执行文件（curl.exe / curl）' }
  const handle = ctx.subprocess.spawn({
    argv: [curl, '-sS', '-m', '20', '-H', `Authorization: Bearer ${apiKey}`, BALANCE_URL],
    cwd: process.cwd(),
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 20000 },
      stderr: { maxBytes: 20000 },
    },
    graceMs: 3000,
  })
  const outcome = await handle.done
  const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  if (outcome.exitCode !== 0) {
    return { status: 'error', message: `curl 退出码 ${String(outcome.exitCode)}：${(stderr || stdout).slice(0, 300)}` }
  }
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch {
    return { status: 'error', message: `DeepSeek 返回的不是有效 JSON：${(stderr || stdout).slice(0, 200)}` }
  }
  const record = data as {
    error?: { message?: unknown }
    balance_infos?: unknown
    is_available?: unknown
  }
  if (record.error !== undefined && typeof record.error.message === 'string') {
    return { status: 'error', message: record.error.message }
  }
  if (!Array.isArray(record.balance_infos)) {
    return { status: 'error', message: `响应缺少 balance_infos：${stdout.slice(0, 200)}` }
  }
  const balances = record.balance_infos.map((item) => {
    const b = item as {
      currency?: unknown
      total_balance?: unknown
      granted_balance?: unknown
      topped_up_balance?: unknown
    }
    return {
      currency: String(b.currency ?? ''),
      total: Number(b.total_balance),
      granted: Number(b.granted_balance),
      toppedUp: Number(b.topped_up_balance),
    }
  })
  return { status: 'ok', at: new Date().toISOString(), isAvailable: record.is_available === true, balances }
}

/**
 * Mount the balance routes: POST /key stores (or clears) the API key in this
 * fiber's memory plus durable storage; GET /balance returns the live balance
 * or a no-key status. The key is loaded at startup from the .env file
 * (falling back to the durable saved key), so no re-entry is needed after a
 * restart.
 * @param ctx - host plugin context carrying webServer and subprocess.
 * @param config - optional overrides: `envFile` and `keyFile` paths.
 */
export function apply(ctx: Context, config: { envFile?: string; keyFile?: string } = {}): void {
  const envFile = config.envFile ?? ENV_FILE
  const keyFile = config.keyFile ?? KEY_FILE
  let apiKey: string | null = null
  let keySource: 'env' | 'saved' | null = null
  // The .env file is the source of truth: it wins when present; the durable
  // saved key is the fallback (e.g. .env was removed after a UI save). A key
  // found in .env is persisted so later starts read the same value.
  const envKey = readEnvKey(envFile)
  if (envKey !== null) {
    apiKey = envKey
    keySource = 'env'
    writeSavedKey(keyFile, envKey)
  } else {
    const savedKey = readSavedKey(keyFile)
    if (savedKey !== null) {
      apiKey = savedKey
      keySource = 'saved'
    }
  }
  const history = new Map<string, HistorySample[]>()
  try {
    const parsed = JSON.parse(readFileSync(HISTORY_FILE, 'utf8')) as { currency: string; samples: HistorySample[] }[]
    for (const entry of parsed) {
      if (Array.isArray(entry.samples) && entry.samples.length > 0) {
        history.set(entry.currency, entry.samples.filter((sample) =>
          Number.isFinite(sample.at) && Number.isFinite(sample.total)))
      }
    }
  } catch {
    // No history yet — the estimation window starts accumulating now.
  }
  let lastWrite = 0
  const persist = (): void => {
    const now = Date.now()
    if (now - lastWrite < 5000) return
    lastWrite = now
    const payload = [...history.entries()].map(([currency, samples]) => ({ currency, samples }))
    void writeFile(HISTORY_FILE, JSON.stringify(payload)).catch(() => {
      // History is best-effort; a failed write only loses the estimate.
    })
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/dsh-dsb-balance',
    handler: async (req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://dsh.local').pathname
      const rest = pathname === '/dsh-dsb-balance' ? '/' : pathname.slice('/dsh-dsb-balance'.length)
      try {
        if (req.method === 'POST' && rest === '/key') {
          const body = (await readJsonBody(req)) as { key?: unknown } | null
          const raw = body !== null && typeof body.key === 'string' ? body.key.trim() : ''
          apiKey = raw === '' ? null : raw
          if (apiKey === null) {
            clearSavedKey(keyFile)
            keySource = null
            writeEnvKey(envFile, null)
          } else {
            writeSavedKey(keyFile, apiKey)
            keySource = 'saved'
            writeEnvKey(envFile, apiKey)
          }
          sendJson(res, 200, { ok: true })
          return
        }
        if (req.method === 'GET' && rest === '/balance') {
          if (apiKey === null) {
            sendJson(res, 200, { status: 'no-key', keySource: null })
            return
          }
          const result = (await fetchBalance(ctx, apiKey)) as {
            status: string
            at?: string
            isAvailable?: boolean
            balances?: BalanceInfo[]
            usage?: UsageEntry[]
          }
          if (result.status === 'ok' && result.balances !== undefined) {
            const now = Date.now()
            for (const balance of result.balances) {
              const samples = history.get(balance.currency) ?? []
              samples.push({ at: now, total: balance.total, granted: balance.granted, toppedUp: balance.toppedUp })
              history.set(balance.currency, samples)
            }
            result.usage = computeUsage(history, now)
            persist()
          }
          sendJson(res, 200, { ...result, keySource })
          return
        }
        sendJson(res, 404, { error: 'not found' })
      } catch (error) {
        sendJson(res, 500, { status: 'error', message: error instanceof Error ? error.message : String(error) })
      }
    },
  }), 'dsb-balance: http routes')
}
