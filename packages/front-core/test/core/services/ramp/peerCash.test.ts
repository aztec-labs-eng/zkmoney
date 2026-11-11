import { describe, expect, it } from "vitest"
import { buildCapabilities } from "@zkp2p/cash"
import { deriveBootstrapKey, type FieldLike } from "../../../../src/oxide/oxideAccountKeys"
import {
  advancePeerCashOut,
  derivePeerCashAccount,
  peerCashFailure,
  peerCashPlatforms,
  peerCashStep,
  type PeerCashChain,
  type PeerCashStep,
} from "../../../../src/core/services/ramp/peerCash"
import { openDatabase } from "../../../../src/engine/database"
import { WalletError } from "../../../../src/engine/errors"
import { memoryBackend } from "../../../../src/engine/memoryBackend"
import { createPeerCashOuts } from "../../../../src/engine/peerCashOuts"
import { loadRecords } from "../../../../src/engine/persistentStore"

const SECRET: FieldLike = { toString: () => `0x${"11".repeat(32)}` }

describe("derivePeerCashAccount", () => {
  // A changed derivation strands every earlier cash-out's funds.
  it("derives the pinned account for each index", () => {
    expect(derivePeerCashAccount(SECRET, 0).address).toBe(
      "0x45FeCCe03aA55F0E2beAcfdf05CF29976F06D268",
    )
    expect(derivePeerCashAccount(SECRET, 1).address).toBe(
      "0xe0824A258dAa50AD219b6f25Fc91501729ac0886",
    )
  })

  it("never derives the account's bootstrap key", () => {
    expect(derivePeerCashAccount(SECRET, 0).address).not.toBe(deriveBootstrapKey(SECRET).address)
  })
})

describe("peerCashPlatforms", () => {
  it("drops the platforms that need Peer's identity attestation, and keeps the rest", () => {
    const all = buildCapabilities("production").platforms
    const kept = peerCashPlatforms(all)
    expect(kept.every((p) => !p.requiresIdentityAttestation)).toBe(true)
    expect(kept.length).toBe(all.filter((p) => !p.requiresIdentityAttestation).length)
    expect(kept.length).toBeLessThan(all.length)
  })
})

const CHAIN: PeerCashChain = { ethereumUsdc: 0n, ethereumWei: 0n, baseUsdc: 0n, inFlight: false }
const USDC = 20_000_000n

describe("peerCashStep", () => {
  it.each<[string, Partial<PeerCashChain>, PeerCashStep]>([
    ["waits for the withdrawal", {}, { kind: "wait" }],
    ["waits for gas before bridging", { ethereumUsdc: USDC }, { kind: "wait" }],
    [
      "bridges landed USDC",
      { ethereumUsdc: USDC, ethereumWei: 1n },
      { kind: "bridge", amount: USDC },
    ],
    ["lists bridged USDC", { baseUsdc: USDC, ethereumWei: 1n }, { kind: "list", amount: USDC }],
    ["sends nothing while a send is unmined", { baseUsdc: USDC, inFlight: true }, { kind: "wait" }],
    [
      "takes the order once Peer has it, even with a send unmined",
      { inFlight: true, depositId: "0xescrow_1" },
      { kind: "listed", depositId: "0xescrow_1" },
    ],
    ["leaves dust below Peer's minimum", { baseUsdc: 999_999n }, { kind: "wait" }],
  ])("%s", (_, chain, step) => {
    expect(peerCashStep({ ...CHAIN, ...chain })).toEqual(step)
  })
})

/** The SDK's error shape. */
const cashError = (code: string) =>
  Object.assign(new Error("peer said no"), { code, retryable: false, remediation: "fix it" })

describe("peerCashFailure", () => {
  it.each([
    ["PAYEE_VERIFICATION_REQUIRED", "peerCash.payeeRejected"],
    ["AMOUNT_BELOW_MINIMUM", "peerCash.belowMinimum"],
    ["ACTIVE_INTENT_BLOCKS_WITHDRAWAL", "peerCash.withdrawBlocked"],
    ["TRANSACTION_STATUS_UNKNOWN", "peerCash.failed"],
  ])("maps Peer's %s to %s, keeping Peer's code as detail", (code, wallet) => {
    expect(peerCashFailure(cashError(code))).toEqual({
      code: wallet,
      detail: `${code}: peer said no`,
    })
  })

  it("keeps a wallet error's own code", () => {
    expect(peerCashFailure(new WalletError("timeout"))).toEqual({ code: "timeout" })
  })
})

describe("advancePeerCashOut", () => {
  const account = derivePeerCashAccount(SECRET, 0)
  const run = async (chain: Partial<PeerCashChain>, send?: () => Promise<never>) => {
    const store = createPeerCashOuts({
      db: openDatabase(memoryBackend(new Map())).scoped("t."),
      now: () => 1,
    })
    const cashOut = await store.create({
      platform: "revolut",
      currency: "EUR",
      payee: "a",
      amount: "1",
    })
    const peerCash = {
      readChain: async () => ({ ...CHAIN, ...chain }),
      bridgeToBase: send ?? (async () => ({ requestId: "relay-1" })),
      list: send ?? (async () => "0xescrow_9"),
    }
    await advancePeerCashOut(cashOut, account, peerCash, store)
    return (await loadRecords(store.view))[0]
  }

  it("records Relay's request once it bridges", async () => {
    expect((await run({ ethereumUsdc: USDC, ethereumWei: 1n }))?.relayRequestId).toBe("relay-1")
  })

  it("records the order it lists", async () => {
    expect((await run({ baseUsdc: USDC }))?.depositId).toBe("0xescrow_9")
  })

  it("records a failed send as a wallet code", async () => {
    const failed = await run({ baseUsdc: USDC }, () =>
      Promise.reject(cashError("PAYEE_REGISTRATION_FAILED")),
    )
    expect(failed?.failure?.code).toBe("peerCash.payeeRejected")
    expect(failed?.depositId).toBeUndefined()
  })
})
