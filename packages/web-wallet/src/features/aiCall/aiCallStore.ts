/**
 * The assistant's own record of each call withdrawal: what the user confirmed and the fallback salt.
 * The salt opens the fallback commitment, so without it a fallback redeposit cannot be claimed. It
 * is written before the burn is sent.
 */
import type { Hex } from "viem"

export interface AiCallEntry {
  operationId: string
  /** The L2 account that sent the burn. */
  account: string
  /** The `CallExecutor` the burn paid. A redeploy replaces the sandbox executor. */
  executor: Hex
  createdAt: number
  request: string
  summary: string
  tier?: string
  target: Hex
  recipient: Hex
  outputSymbol: string
  /** The output token's decimals. 18 when absent. */
  outputDecimals?: number
  minOut: string
  /** Secret of the fallback commitment. */
  fallbackSalt: string
  fallbackCommitment: Hex
  claimed?: boolean
}

const KEY = "zkm.aiCall.entries.v1"

function read(): AiCallEntry[] {
  try {
    const raw = window.localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as AiCallEntry[]) : []
  } catch {
    return []
  }
}

function write(entries: AiCallEntry[]): void {
  window.localStorage.setItem(KEY, JSON.stringify(entries))
  listeners.forEach((listener) => listener())
}

const listeners = new Set<() => void>()

export const aiCallStore = {
  list: (): AiCallEntry[] => read().sort((a, b) => b.createdAt - a.createdAt),
  put(entry: AiCallEntry): void {
    write([...read().filter((e) => e.operationId !== entry.operationId), entry])
  },
  patch(operationId: string, fields: Partial<AiCallEntry>): void {
    write(read().map((e) => (e.operationId === operationId ? { ...e, ...fields } : e)))
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
