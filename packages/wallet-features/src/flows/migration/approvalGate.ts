import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"

export interface ApprovalAsk {
  number: number
  total: number
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let grants = 0
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let waiter: { resolve: () => void; reject: (error: Error) => void } | undefined
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const asked = memoryStore<ApprovalAsk | null>(null)

export const approvalAsk: ReadonlyStore<ApprovalAsk | null> = asked.readonly

export function grantApproval(): void {
  if (!waiter) {
    grants++
    return
  }
  const { resolve } = waiter
  waiter = undefined
  asked.set(null)
  resolve()
}

export function resetApprovals(): void {
  grants = 0
  const pending = waiter
  waiter = undefined
  asked.set(null)
  pending?.reject(new WalletError("aborted", "Cancelled"))
}

export function beforeApproval(
  approved: number,
  total: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  if (grants > 0) {
    grants--
    return Promise.resolve()
  }
  waiter?.reject(new WalletError("aborted", "Cancelled"))
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject }
    waiter = entry
    asked.set({ number: approved + 1, total })
    signal?.addEventListener(
      "abort",
      () => {
        if (waiter !== entry) return
        waiter = undefined
        asked.set(null)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}
