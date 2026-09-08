import { describe, expect, it, vi } from "vitest"
import { predictSwapEscrowAddressLocally, SwapRoute } from "@oxide/l1-contracts"
import { getAddress } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { deriveSwapEscrowRecoveryKey } from "../../../src/oxide/oxideAccountKeys"
import { encodeSwapNonceIndex } from "../../../src/core/services/bridge/swapEscrowArgs"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import {
  WithdrawEventScanner,
  type ScannedWithdrawEvent,
  type WithdrawEventSource,
} from "../../../src/core/services/bridge/WithdrawEventScanner"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { makeScheduler } from "../../utils/xmtpReceiveFixtures"

const ME = "0x" + "aa".repeat(32)
const RECIPIENT = "0x1111111111111111111111111111111111111111"
const FACTORY = getAddress("0xfafafafafafafafafafafafafafafafafafafafa")
const SECRET = { toString: () => "0x" + "42".repeat(32) }
const DAI = 10n ** 18n
const TIP = 100_000_000_000_000_000n // WITHDRAW_PROCESSOR_TIP

function directEvent(overrides: Partial<ScannedWithdrawEvent> = {}): ScannedWithdrawEvent {
  return {
    txHash: "0x" + "01".repeat(32),
    from: ME,
    l1Recipient: RECIPIENT,
    amount: (10n * DAI + TIP).toString(),
    blockNumber: 10,
    meta: { kind: "direct" },
    ...overrides,
  }
}

function swapEvent(nonceIndex = 3n, l1Recipient?: string): ScannedWithdrawEvent {
  const nonce = encodeSwapNonceIndex(nonceIndex)
  const recoveryAddress = deriveSwapEscrowRecoveryKey(SECRET, nonce).address
  const escrow = predictSwapEscrowAddressLocally(FACTORY, {
    route: SwapRoute.USDC,
    recipient: RECIPIENT,
    recoveryAddress,
    relayerTip: 5n * DAI,
    nonce,
  })
  return directEvent({
    txHash: "0x" + "02".repeat(32),
    l1Recipient: l1Recipient ?? escrow,
    amount: (100n * DAI + TIP).toString(),
    meta: {
      kind: "swap",
      recipient: RECIPIENT,
      output: "USDC",
      nonceIndex,
      factory: FACTORY,
      relayerTip: 5n * DAI,
    },
  })
}

function harness(opts: {
  events: ScannedWithdrawEvent[]
  secret?: () => Promise<typeof SECRET | undefined>
}) {
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  const adapter = new InMemoryStorageAdapter()
  const store = WithdrawalStorage.get(adapter)
  const rebuilt: WithdrawalRecord[] = []
  const source: WithdrawEventSource = {
    headBlock: async () => 100,
    listOwn: async () => opts.events,
    blockTimestampMs: async (b) => b * 1000,
  }
  const scanner = new WithdrawEventScanner({
    source,
    storage: adapter,
    store,
    tokenSymbol: "DAI",
    masterSecret: opts.secret ?? (async () => SECRET),
    deployment: async () => ({ portal: "0x01", pool: "0x02", l2Token: "0x03" }),
    onRebuilt: async (r) => void rebuilt.push(r),
    scheduler: makeScheduler(),
    now: () => 5,
  })
  return { store, scanner, rebuilt, adapter }
}

const ctx = { accountAddress: ME, networkId: "net" }

describe("WithdrawEventScanner", () => {
  it("rebuilds a direct withdrawal in the post-burn phase from the event alone", async () => {
    const h = harness({ events: [directEvent()] })
    await h.scanner.start(ctx)
    h.scanner.stop()
    const record = h.store.getByL2TxHash(directEvent().txHash)!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      amount: "10",
      rawAmount: (10n * DAI + TIP).toString(),
      processorTip: TIP.toString(),
      phase: "l2_mined",
      blockNumber: 10,
      startTime: 10_000,
      networkId: "net",
      deployment: { portal: "0x01" },
    })
    expect(record.swapOutput).toBeUndefined()
    expect(h.rebuilt).toHaveLength(1)
    expect(await h.adapter.getItem(`@obsidion/withdraw-scan/cursor/v1/net/${ME}`)).toBe("100")
  })

  it("rebuilds a swap withdrawal with the derived recovery address and escrow", async () => {
    const event = swapEvent()
    const h = harness({ events: [event] })
    await h.scanner.start(ctx)
    h.scanner.stop()
    const record = h.store.getByL2TxHash(event.txHash)!
    expect(record).toMatchObject({
      recipient: RECIPIENT,
      swapOutput: "USDC",
      swapEscrow: event.l1Recipient,
      swapNonce: encodeSwapNonceIndex(3n),
      swapEscrowFactory: FACTORY,
      swapRelayerTip: (5n * DAI).toString(),
      amount: "100",
    })
    expect(record.swapRecoveryAddress).toBe(
      deriveSwapEscrowRecoveryKey(SECRET, encodeSwapNonceIndex(3n)).address,
    )
    expect(h.store.nextSwapNonce()).toBe(encodeSwapNonceIndex(4n))
  })

  it("drops a swap event whose meta does not reproduce the escrow the burn paid", async () => {
    const h = harness({ events: [swapEvent(3n, RECIPIENT)] })
    await h.scanner.start(ctx)
    h.scanner.stop()
    expect(h.store.list()).toHaveLength(0)
    expect(await h.adapter.getItem(`@obsidion/withdraw-scan/cursor/v1/net/${ME}`)).toBe("100")
  })

  it("defers a swap event while the secret is locked, and still lands the direct one", async () => {
    const h = harness({ events: [directEvent(), swapEvent()], secret: async () => undefined })
    await h.scanner.start(ctx)
    h.scanner.stop()
    expect(h.store.list()).toHaveLength(1)
    expect(await h.adapter.getItem(`@obsidion/withdraw-scan/cursor/v1/net/${ME}`)).toBeNull()
  })

  it("skips events the store already holds and other accounts' events", async () => {
    const h = harness({
      events: [
        directEvent(),
        directEvent({ from: "0x" + "bb".repeat(32), txHash: "0x" + "03".repeat(32) }),
      ],
    })
    await h.store.create({
      localId: "local",
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "10",
      tokenSymbol: "DAI",
      l2TxHash: directEvent().txHash as WithdrawalRecord["l2TxHash"],
      phase: "done",
      startTime: 1,
    })
    const create = vi.spyOn(h.store, "create")
    await h.scanner.start(ctx)
    h.scanner.stop()
    expect(create).not.toHaveBeenCalled()
    expect(h.store.list()).toHaveLength(1)
  })
})
