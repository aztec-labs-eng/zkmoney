/**
 * The assistant's own record of each call withdrawal: what the user confirmed and the fallback salt.
 * The salt opens the fallback commitment, so without it a fallback redeposit cannot be claimed. It
 * is written before the burn is sent.
 */
import type { Hex } from "viem"

export interface AiCallEntry {
  operationId: string
  /** The withdrawal record, once the burn is seeded. */
  localId?: string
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
  try {
    window.localStorage.setItem(KEY, JSON.stringify(entries))
  } catch {
    // A private window can refuse storage; the panel then keeps the entry in memory only.
  }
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
