import type { TxReceiptLike } from "../../src/core/services/transactions/nodeLike"
import type { UpsertHintInput } from "../../src/core/services/transactions/types"
import type { TokenTransaction } from "../../src/types/transactions"
import type {
  NewIncomingTokenTx,
  OffchainTransferEnvelope,
  TransferEventClaimsEnvelope,
} from "../../src/xmtp/receiverTypes"

export function makeXmtpReceiveEnvelope(
  overrides: Partial<OffchainTransferEnvelope> = {},
): OffchainTransferEnvelope {
  return {
    ciphertext: ["0xaa", "0xbb"],
    recipient: "0xrecipient",
    contractAddress: "0xcontract",
    txHash: "0xtx",
    anchorBlockTimestamp: "1700000000",
    blockNumber: 100,
    ...overrides,
  }
}

export function makeXmtpReceiveClaims(
  overrides: Partial<TransferEventClaimsEnvelope> = {},
): TransferEventClaimsEnvelope {
  return {
    sender: "0xsender",
    recipient: "0xrecipient",
    amount: "1000",
    blockNumber: 100,
    txHash: "0xtx",
    useRawAmount: true,
    ...overrides,
  }
}

export function makePendingHintInput(overrides: Partial<UpsertHintInput> = {}): UpsertHintInput {
  return {
    txHash: "0xABC",
    accountAddress: "0xAlice",
    networkId: "testnet-alpha",
    hintPayload: makeXmtpReceiveEnvelope(),
    claims: makeXmtpReceiveClaims(),
    senderTag: "alice",
    xmtpMessageId: "msg-1",
    memo: "thx",
    receivedAt: 1_000,
    tokenSymbol: "USDC",
    tokenDecimals: 6,
    ...overrides,
  }
}

export function makeReceipt(
  overrides: Partial<TxReceiptLike> & { status: TxReceiptLike["status"] },
): TxReceiptLike {
  return { status: overrides.status, blockNumber: overrides.blockNumber }
}

export interface FakeScheduler {
  setTimeout: (cb: () => void, ms: number) => unknown
  clearTimeout: (h: unknown) => void
  advance: (ms: number) => Promise<void>
  pendingCount: () => number
  now: () => number
}

export function makeScheduler(initialNow = 0): FakeScheduler {
  let now = initialNow
  const handles = new Map<number, { fireAt: number; cb: () => void }>()
  let nextId = 1
  return {
    setTimeout(cb, ms) {
      const id = nextId++
      handles.set(id, { fireAt: now + ms, cb })
      return id
    },
    clearTimeout(h) {
      handles.delete(h as number)
    },
    async advance(ms: number) {
      now += ms
      let progressed = true
      while (progressed) {
        progressed = false
        const due = [...handles.entries()]
          .filter(([, h]) => h.fireAt <= now)
          .sort(([, a], [, b]) => a.fireAt - b.fireAt)
        for (const [id, h] of due) {
          if (!handles.has(id)) continue
          handles.delete(id)
          h.cb()
          progressed = true
          await Promise.resolve()
          await Promise.resolve()
        }
      }
    },
    pendingCount: () => handles.size,
    now: () => now,
  }
}

export function fakeIncomingTokenTx(input: NewIncomingTokenTx): TokenTransaction {
  return {
    txHash: input.txHash,
    timestamp: input.timestamp,
    status: "success",
    action: "receive",
    token: input.token,
    from: input.from,
    senderL2Address: input.senderL2Address,
    to: input.to,
    memo: input.memo,
    xmtpMessageId: input.xmtpMessageId,
  } as unknown as TokenTransaction
}
