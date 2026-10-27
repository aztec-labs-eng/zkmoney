/**
 * The assistant's own record of each call withdrawal: what the user confirmed and the fallback salt.
 * The salt opens the fallback commitment, so without it a fallback redeposit cannot be claimed. It
 * is written before the burn is sent.
 */
import type { Hex } from "viem"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

export interface AiCallEntry {
  operationId: string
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

const KEY = "aiCall.entries.v1"

async function read(): Promise<AiCallEntry[]> {
  const raw = await webStorage.getItem(KEY)
  return raw ? (JSON.parse(raw) as AiCallEntry[]) : []
}

async function write(entries: AiCallEntry[]): Promise<void> {
  await webStorage.setItem(KEY, JSON.stringify(entries))
  listeners.forEach((listener) => listener())
}

const listeners = new Set<() => void>()

/** Lives in the active account's wallet database, so each account sees only its own entries. */
export const aiCallStore = {
  list: async (): Promise<AiCallEntry[]> =>
    (await read()).sort((a, b) => b.createdAt - a.createdAt),
  async put(entry: AiCallEntry): Promise<void> {
    await write([...(await read()).filter((e) => e.operationId !== entry.operationId), entry])
  },
  async patch(operationId: string, fields: Partial<AiCallEntry>): Promise<void> {
    await write(
      (await read()).map((e) => (e.operationId === operationId ? { ...e, ...fields } : e)),
    )
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
