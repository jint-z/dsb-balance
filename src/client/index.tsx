/**
 * DeepSeek API balance display, browser half: an always-visible floating pill
 * (bottom-right), a sidebar footer action, and an expandable detail panel.
 * All three read one shared store polled every 30 seconds against the
 * same-origin /dsh-dsb-balance routes of the node half.
 */

import { useEffect, useState, type ReactElement } from 'react'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
// Empty type imports carry the slots Context merge and the typed slot spec
// for the overlay seat this package registers into.
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'

// ---- shared store: every surface reads one live state, one poller ----------

interface BalanceInfo {
  currency: string
  total: number
}

interface UsageEntry {
  currency: string
  coveredMs: number
  consumed: number
}

interface Store {
  phase: 'loading' | 'no-key' | 'ready' | 'error'
  balances: BalanceInfo[]
  usage: UsageEntry[]
  isAvailable: boolean | null
  at: string | null
  keySource: 'env' | 'saved' | null
  message: string
  open: boolean
}

const store: Store = {
  phase: 'loading',
  balances: [],
  usage: [],
  isAvailable: null,
  at: null,
  keySource: null,
  message: '',
  open: false,
}

const listeners = new Set<() => void>()
let inflight = false

function setState(patch: Partial<Store>): void {
  Object.assign(store, patch)
  for (const listener of [...listeners]) listener()
}

const POLL_MS = 30000

interface BalanceResponse {
  status: string
  balances?: BalanceInfo[]
  usage?: UsageEntry[]
  isAvailable?: boolean
  at?: string | null
  keySource?: 'env' | 'saved' | null
  message?: string
}

async function refresh(): Promise<void> {
  if (inflight) return
  inflight = true
  try {
    const response = await fetch('/dsh-dsb-balance/balance')
    const result = await response.json() as BalanceResponse
    if (result.status === 'no-key') {
      setState({ phase: 'no-key' })
    } else if (result.status === 'ok') {
      setState({
        phase: 'ready',
        balances: result.balances ?? [],
        usage: result.usage ?? [],
        isAvailable: result.isAvailable === true,
        at: result.at ?? null,
        keySource: result.keySource ?? null,
      })
    } else {
      setState({ phase: 'error', message: String(result.message ?? '未知错误') })
    }
  } catch (error) {
    setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
  } finally {
    inflight = false
  }
}

async function saveKey(key: string): Promise<void> {
  const trimmed = key.trim()
  if (trimmed === '') return
  try {
    await fetch('/dsh-dsb-balance/key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: trimmed }),
    })
    setState({ phase: 'loading' })
  } catch (error) {
    setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
  }
  void refresh()
}

async function clearKey(): Promise<void> {
  try {
    await fetch('/dsh-dsb-balance/key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: '' }),
    })
  } catch {
    // The next poll settles the phase either way.
  }
  setState({ phase: 'no-key' })
}

function useStore(): Store {
  const [, force] = useState(0)
  useEffect(() => {
    const listener = () => { force((value) => value + 1) }
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  return store
}

// ---- shared presenters -----------------------------------------------------

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const s = n.toFixed(4).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

function fmtTime(iso: string | null): string {
  if (iso === null) return '—'
  const d = new Date(iso)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function fmtDur(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60000))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`
}

const COLOR = {
  labelPrimary: 'var(--dsw-alias-label-primary)',
  labelSecondary: 'var(--dsw-alias-label-secondary)',
  border: 'var(--dsw-alias-border-l1)',
  borderStrong: 'var(--dsw-alias-border-l2)',
  bg: 'var(--dsw-alias-bg-layer-1)',
  bgOverlay: 'var(--dsw-alias-bg-overlay)',
  ok: 'var(--dsw-alias-state-success-primary)',
  warn: 'var(--dsw-alias-state-warn-primary)',
  err: 'var(--dsw-alias-state-error-primary)',
} as const

function KeyInput(): ReactElement {
  const [keyInput, setKeyInput] = useState('')
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <input
        type="password"
        placeholder="sk-… 输入 DeepSeek API Key"
        value={keyInput}
        onChange={(event) => { setKeyInput(event.target.value) }}
        onKeyDown={(event) => { if (event.key === 'Enter') void saveKey(keyInput) }}
        style={{
          flex: 1,
          minWidth: 0,
          boxSizing: 'border-box',
          padding: '6px 8px',
          border: `1px solid ${COLOR.border}`,
          borderRadius: 6,
          background: COLOR.bg,
          color: COLOR.labelPrimary,
          fontSize: 12,
        }}
      />
      <button
        type="button"
        disabled={keyInput.trim() === ''}
        onClick={() => { void saveKey(keyInput) }}
        style={buttonStyle}
      >
        保存并查询
      </button>
    </div>
  )
}

const buttonStyle: React.CSSProperties = {
  marginTop: 6,
  padding: '5px 12px',
  border: `1px solid ${COLOR.borderStrong}`,
  borderRadius: 6,
  background: COLOR.bg,
  color: COLOR.labelPrimary,
  cursor: 'pointer',
  fontSize: 12,
}

function BalanceBody(): ReactElement {
  const state = useStore()
  if (state.phase === 'loading') {
    return <div style={{ fontSize: 12, color: COLOR.labelSecondary }}>正在获取余额…</div>
  }
  if (state.phase === 'no-key') {
    return (
      <div>
        <div style={{ fontSize: 12, color: COLOR.labelSecondary }}>
          尚未设置 API Key。输入后 Key 会持久保存（并同步写入 D:\dsh\deepseek-harness\.env），
          以后每次启动自动加载，无需重复输入。
        </div>
        <KeyInput />
      </div>
    )
  }
  if (state.phase === 'error') {
    return (
      <div>
        <div style={{ marginBottom: 6, color: COLOR.err }}>查询失败：{state.message}</div>
        <KeyInput />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" onClick={() => { void refresh() }} style={buttonStyle}>重试</button>
        </div>
      </div>
    )
  }
  const rows: ReactElement[] = []
  for (const balance of state.balances) {
    const currency = balance.currency === '' ? '?' : balance.currency
    const symbol = balance.currency === 'CNY' ? '¥' : `${balance.currency} `
    const usage = state.usage.find((entry) => entry.currency === balance.currency)
    rows.push(
      <div key={currency} style={rowStyle}>
        <span style={{ color: COLOR.labelSecondary }}>{currency}</span>
        <span>{fmt(balance.total)}</span>
      </div>,
    )
    rows.push(
      <div key={`${currency}-usage`} style={rowStyle}>
        <span style={{ color: COLOR.labelSecondary }}>过去24小时用量</span>
        <span>{usage === undefined ? '—' : `${symbol}${fmt(usage.consumed)}`}</span>
      </div>,
    )
    if (usage !== undefined && usage.coveredMs < 24 * 60 * 60 * 1000) {
      rows.push(
        <div key={`${currency}-usage-note`} style={{ fontSize: 12, color: COLOR.labelSecondary, padding: '2px 0' }}>
          基于余额变化估算 · 已记录 {fmtDur(usage.coveredMs)}
        </div>,
      )
    }
  }
  const badge = state.isAvailable === null
    ? null
    : (
      <span style={{ color: state.isAvailable ? COLOR.ok : COLOR.warn }}>
        {state.isAvailable ? '● 可用' : '● 不可用'}
      </span>
    )
  const keyLabel = state.keySource === 'env'
    ? 'Key 来自 .env'
    : state.keySource === 'saved'
      ? 'Key 已保存'
      : null
  return (
    <div>
      <div style={rowStyle}>
        <span>DeepSeek API 余额</span>
        {badge}
      </div>
      {rows}
      <div style={{ fontSize: 12, color: COLOR.labelSecondary, marginTop: 8 }}>
        上次更新 {fmtTime(state.at)} · 每 30 秒自动刷新{keyLabel === null ? '' : ` · ${keyLabel}`}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" onClick={() => { void refresh() }} style={buttonStyle}>立即刷新</button>
        <button type="button" onClick={() => { void clearKey() }} style={buttonStyle}>更换 Key</button>
      </div>
    </div>
  )
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  gap: 12,
  padding: '4px 0',
  borderBottom: `1px dashed ${COLOR.border}`,
}

// ---- surfaces --------------------------------------------------------------

function statusDot(state: Store): { dot: string; label: string } {
  if (state.phase === 'ready') {
    return { dot: state.isAvailable ? COLOR.ok : COLOR.warn, label: '¥' + fmt(state.balances[0]?.total ?? NaN) }
  }
  if (state.phase === 'error') return { dot: COLOR.err, label: '错误' }
  if (state.phase === 'no-key') return { dot: COLOR.labelSecondary, label: '未设置' }
  return { dot: COLOR.labelSecondary, label: '…' }
}

/**
 * Measure the distance from the viewport bottom to the composer input bar's
 * bottom edge so the floating pill can align with it. Null when the composer
 * is not present (hero phase, no session).
 */
function useComposerOffset(): number | null {
  const [offset, setOffset] = useState<number | null>(null)
  useEffect(() => {
    const measure = () => {
      const el = document.querySelector('[data-slot="conversation.composer.bar"]')
      if (el === null) {
        setOffset(null)
        return
      }
      const rect = el.getBoundingClientRect()
      // The composer must be visible and docked near the viewport bottom. The
      // slot wrapper can stay in the DOM while hidden (a composer takeover
      // hides rather than unmounts it) with an all-zero rect; aligning to that
      // would shove the pill off-screen.
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.bottom > window.innerHeight) {
        setOffset(null)
        return
      }
      setOffset(Math.min(160, Math.max(0, window.innerHeight - rect.bottom)))
    }
    measure()
    window.addEventListener('resize', measure)
    const timer = setInterval(measure, 2000)
    return () => {
      window.removeEventListener('resize', measure)
      clearInterval(timer)
    }
  }, [])
  return offset
}

function Overlay(): ReactElement | null {
  const state = useStore()
  const composerOffset = useComposerOffset()
  const bottom = composerOffset ?? 20
  const { dot, label } = statusDot(state)
  return (
    <div>
      <button
        type="button"
        title="DeepSeek API 余额"
        aria-label={`DeepSeek API 余额 ${label}`}
        onClick={() => { setState({ open: !state.open }) }}
        style={{
          position: 'fixed',
          bottom,
          right: 20,
          pointerEvents: 'auto',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          fontFamily: 'inherit',
          fontSize: 13,
          color: COLOR.labelPrimary,
          padding: '8px 14px',
          border: `1px solid ${COLOR.borderStrong}`,
          borderRadius: 999,
          background: COLOR.bgOverlay,
          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.2)',
          cursor: 'pointer',
          zIndex: 9999,
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: dot, flex: 'none' }} />
        <span style={{ fontWeight: 600 }}>DeepSeek {label}</span>
      </button>
      {state.open && (
        <div
          style={{
            position: 'fixed',
            bottom: bottom + 46,
            right: 20,
            width: 300,
            pointerEvents: 'auto',
            fontFamily: 'inherit',
            fontSize: 13,
            color: COLOR.labelPrimary,
            padding: 12,
            border: `1px solid ${COLOR.border}`,
            borderRadius: 12,
            background: COLOR.bgOverlay,
            boxShadow: '0 8px 30px rgba(0, 0, 0, 0.18)',
            zIndex: 9999,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontWeight: 600 }}>DeepSeek API 余额</span>
            <button
              type="button"
              aria-label="关闭"
              onClick={() => { setState({ open: false }) }}
              style={{ ...buttonStyle, marginTop: 0, padding: '2px 8px' }}
            >
              ✕
            </button>
          </div>
          <BalanceBody />
        </div>
      )}
    </div>
  )
}

// ---- plugin -----------------------------------------------------------------

/** Required service: the slot registry. */
export const inject = ['slots']

/**
 * Mount the balance surfaces and the 30-second poller.
 * @param ctx - client plugin context carrying the slot registry.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    void refresh()
    const timer = setInterval(() => { void refresh() }, POLL_MS)
    return () => { clearInterval(timer) }
  }, 'dsb-balance: polling')

  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    { name: 'shell.overlay', id: 'dsb-balance-overlay', order: 10 },
    Overlay,
  ))
}
