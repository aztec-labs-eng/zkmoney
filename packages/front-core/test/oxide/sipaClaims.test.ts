import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"

const mocks = vi.hoisted(() => ({
  fetchSipaNotes: vi.fn(),
  readSweepEvents: vi.fn(),
  readDepositMessageKey: vi.fn(),
  readSipaFundingStatus: vi.fn(),
  computeStealthRecipientHash: vi.fn(),
  deriveRecoveryAddress: vi.fn(),
  computeSIPAAddress: vi.fn(),
  isL1ToL2MessageReady: vi.fn(),
  canonicalGenerationStack: vi.fn(() => "v5"),
}))

// The composition's collaborators are all unit-tested in their own modules
// (sdk reads, front-core crypto); here they are mocked so the test pins the
// ORCHESTRATION: sequencing, store patches, dedup, and failure isolation.
vi.mock("@obsidion/sdk", () => ({
  fetchSipaNotes: mocks.fetchSipaNotes,
  readSweepEvents: mocks.readSweepEvents,
  readDepositMessageKey: mocks.readDepositMessageKey,
  readSipaFundingStatus: mocks.readSipaFundingStatus,
}))
vi.mock("../../src/core/services/deposits/sipa/sipaAddress", () => ({
  computeSIPAAddress: mocks.computeSIPAAddress,
}))
vi.mock("../../src/core/services/deposits/sipa/stealth", () => ({
  computeStealthRecipientHash: mocks.computeStealthRecipientHash,
  deriveRecoveryAddress: mocks.deriveRecoveryAddress,
}))
vi.mock("src/core", () => ({
  canonicalGenerationStack: mocks.canonicalGenerationStack,
}))
vi.mock("@aztec/aztec.js/messaging", () => ({
  isL1ToL2MessageReady: mocks.isL1ToL2MessageReady,
}))
vi.mock("@aztec/foundation/eth-address", () => ({
  EthAddress: { fromString: (value: string) => ({ toString: () => value.toLowerCase() }) },
}))

import { syncSipaDeposits, type SipaDepositSyncDeps } from "../../src/oxide/sipaClaims"

const SIPA_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address
const SIPA_B = "0xcccccccccccccccccccccccccccccccccccccccc" as Address
const RECIPIENT_HEX = "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456"
const TX_HASH = `0x${"ab".repeat(32)}`

const TUPLE = {
  registry: "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f",
  pool: "0x1DDbB070F55c51b970cba7Ae185A1adC8BcC43DF",
  depositFeeStore: "0x6f94c6c6014199ae899e086ec75b6a2245371ce3",
  portal: "0x7992CD55908B19b60bc46926dEb9B1f1DFb6E0A9",
  rollupVersion: "4127419662",
} as unknown as OxideEnvTuple

/** Fr-like fake: toString is all the composition uses. */
function fr(hex: string) {
  return { toString: () => hex, toBigInt: () => BigInt(hex) }
}

function makeStore() {
  const records = new Map<string, Record<string, unknown>>()
  return {
    records,
    get: vi.fn((address: string) => records.get(address.toLowerCase()) ?? null),
    upsert: vi.fn(
      async (
        address: string,
        patch: Record<string, unknown>,
        fallback?: Record<string, unknown>,
      ) => {
        const key = address.toLowerCase()
        const existing = records.get(key)
        const next = existing ? { ...existing, ...patch } : { ...(fallback ?? {}), ...patch }
        records.set(key, next)
        return next
      },
    ),
  }
}

function makeDeps(store = makeStore()) {
  const tokenService = { claimSweptDeposit: vi.fn(async () => undefined) }
  const deps = {
    // Only Registry.sipaImplementation() is read directly off the client (computeSIPAAddress
    // is mocked), so a single readContract stub satisfies the derivation input.
    publicClient: {
      readContract: vi.fn(async () => "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"),
    } as never,
    node: {} as never,
    broadcaster: { marker: "broadcaster" } as never,
    tokenService,
    store,
    tuple: TUPLE,
    recipient: { toString: () => RECIPIENT_HEX } as never,
    stealthPublicKey: { x: 1n, y: 2n },
    token: {
      address: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b" as Address,
      symbol: "BOLD",
      decimals: 6,
    },
    l1ChainId: 11155111,
  } satisfies SipaDepositSyncDeps
  return { deps, store, tokenService }
}

const SECRET_A = fr(`0x${"11".repeat(32)}`)
const SECRET_B = fr(`0x${"22".repeat(32)}`)

/** SIPANote-shaped fake for the fetchSipaNotes mock. */
function note(secret: ReturnType<typeof fr>) {
  return { sharedSecretSalt: secret, resweepable: false }
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.computeStealthRecipientHash.mockImplementation((secret: { toString(): string }) =>
    fr(`0xhash${secret.toString().slice(4, 8)}`),
  )
  mocks.deriveRecoveryAddress.mockImplementation(() => ({
    toString: () => "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
  }))
  mocks.computeSIPAAddress.mockImplementation(() => ({ toString: () => SIPA_A }))
  mocks.isL1ToL2MessageReady.mockResolvedValue(true)
  mocks.readDepositMessageKey.mockResolvedValue(fr(`0x${"0a".repeat(32)}`))
})

describe("syncSipaDeposits", () => {
  it("discovers a note, reads its settled Sweep, claims, and lands the record on claimed", async () => {
    const { deps, store, tokenService } = makeDeps()
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([
      { index: 7n, amount: 990_000n, blockNumber: 1n, txHash: TX_HASH },
    ])

    const result = await syncSipaDeposits(deps)

    expect(result).toMatchObject({ discovered: 1, claimed: 1, pendingSettlement: 0, failed: 0 })
    expect(tokenService.claimSweptDeposit).toHaveBeenCalledWith({
      inboxIndex: 7n,
      amount: 990_000n,
      recipient: deps.recipient,
      sharedSecretSalt: SECRET_A,
    })
    const record = store.records.get(SIPA_A)
    expect(record).toMatchObject({
      phase: "claimed",
      inboxIndex: "7",
      claimedInboxIndexes: ["7"],
      netAmount: "990000",
      amount: "0.99",
      sweepTxHash: TX_HASH,
      messageSecret: SECRET_A.toString(),
      recipientL2Address: RECIPIENT_HEX,
    })
  })

  it("marks an unsettled sweep pendingClaim and does not claim yet", async () => {
    const { deps, store, tokenService } = makeDeps()
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([
      { index: 7n, amount: 990_000n, blockNumber: 1n, txHash: TX_HASH },
    ])
    mocks.isL1ToL2MessageReady.mockResolvedValue(false)

    const result = await syncSipaDeposits(deps)

    expect(result).toMatchObject({ claimed: 0, pendingSettlement: 1 })
    expect(tokenService.claimSweptDeposit).not.toHaveBeenCalled()
    expect(store.records.get(SIPA_A)).toMatchObject({ phase: "pendingClaim", inboxIndex: "7" })
  })

  it("on the v4 generation, checks readiness via getBlock/checkpoint instead of the v5 helper", async () => {
    mocks.canonicalGenerationStack.mockReturnValue("v4")
    try {
      const store = makeStore()
      const { deps, tokenService } = makeDeps(store)
      ;(deps as { node: unknown }).node = {
        getL1ToL2MessageCheckpoint: vi.fn(async () => 5),
        getBlock: vi.fn(async () => ({ checkpointNumber: 6 })),
      }
      mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
      mocks.readSweepEvents.mockResolvedValue([
        { index: 7n, amount: 990_000n, blockNumber: 1n, txHash: TX_HASH },
      ])

      const result = await syncSipaDeposits(deps)

      expect(result).toMatchObject({ claimed: 1, failed: 0 })
      expect(tokenService.claimSweptDeposit).toHaveBeenCalledTimes(1)
      expect(mocks.isL1ToL2MessageReady).not.toHaveBeenCalled()
    } finally {
      mocks.canonicalGenerationStack.mockReturnValue("v5")
    }
  })

  it("skips inbox indexes already claimed; a NEW sweep on the same SIPA claims independently", async () => {
    const store = makeStore()
    store.records.set(SIPA_A, {
      phase: "claimed",
      claimedInboxIndexes: ["7"],
      messageSecret: SECRET_A.toString(),
    })
    const { deps, tokenService } = makeDeps(store)
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([
      { index: 7n, amount: 990_000n, blockNumber: 1n, txHash: TX_HASH },
      { index: 9n, amount: 500_000n, blockNumber: 2n, txHash: TX_HASH },
    ])

    const result = await syncSipaDeposits(deps)

    expect(result.claimed).toBe(1)
    expect(tokenService.claimSweptDeposit).toHaveBeenCalledTimes(1)
    expect(tokenService.claimSweptDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ inboxIndex: 9n }),
    )
    expect(store.records.get(SIPA_A)).toMatchObject({ claimedInboxIndexes: ["7", "9"] })
  })

  it("flips an unsweepable funding (balance ≤ fee) to recoverable; sweepable-but-unswept stays sweeping", async () => {
    const { deps, store } = makeDeps()
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A), note(SECRET_B)])
    mocks.computeSIPAAddress
      .mockImplementationOnce(() => ({ toString: () => SIPA_A }))
      .mockImplementationOnce(() => ({ toString: () => SIPA_B }))
    mocks.readSweepEvents.mockResolvedValue([])
    mocks.readSipaFundingStatus
      .mockResolvedValueOnce({ balance: 50n, fee: 100n, sweepable: false })
      .mockResolvedValueOnce({ balance: 500n, fee: 100n, sweepable: true })

    const result = await syncSipaDeposits(deps)

    expect(result).toMatchObject({ discovered: 2, recoverable: 1 })
    expect(store.records.get(SIPA_A)).toMatchObject({ phase: "recoverable" })
    expect(store.records.get(SIPA_B)).toMatchObject({ phase: "sweeping" })
  })

  it("processes duplicate secrets once and isolates per-note failures", async () => {
    const { deps, store, tokenService } = makeDeps()
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A), note(SECRET_A), note(SECRET_B)])
    mocks.computeSIPAAddress.mockImplementation(
      (inputs: { recipientCommitment: { toString(): string } }) =>
        inputs.recipientCommitment.toString().includes("1111")
          ? { toString: () => SIPA_A }
          : { toString: () => SIPA_B },
    )
    mocks.readSweepEvents.mockImplementation(async (_client: never, sipa: string) => {
      if (sipa === SIPA_A) throw new Error("rpc hiccup")
      return [{ index: 3n, amount: 100_000n, blockNumber: 1n, txHash: TX_HASH }]
    })

    const result = await syncSipaDeposits(deps)

    expect(result).toMatchObject({ discovered: 2, claimed: 1, failed: 1 })
    expect(tokenService.claimSweptDeposit).toHaveBeenCalledTimes(1)
    expect(store.records.get(SIPA_B)).toMatchObject({ phase: "claimed" })
  })

  it("backfills empty discovery-derived fields on an existing self-initiated record", async () => {
    const store = makeStore()
    // Self-initiated create: record exists before discovery, derived fields empty.
    store.records.set(SIPA_A, {
      phase: "funded",
      messageSecret: "",
      recipientHash: "",
      recoveryAddress: "",
      amount: "1.0",
    })
    const { deps } = makeDeps(store)
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([])
    mocks.readSipaFundingStatus.mockResolvedValue({ balance: 0n, fee: 100n, sweepable: false })

    await syncSipaDeposits(deps)

    expect(store.records.get(SIPA_A)).toMatchObject({
      phase: "funded",
      messageSecret: SECRET_A.toString(),
      recipientHash: `0xhash1111`,
      recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
      amount: "1.0",
    })
  })

  it("never overwrites non-empty derived fields; patches only the empty ones", async () => {
    const store = makeStore()
    store.records.set(SIPA_A, {
      phase: "funded",
      messageSecret: "",
      recipientHash: "0xexistinghash",
      recoveryAddress: "0xexistingrecovery",
    })
    const { deps } = makeDeps(store)
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([])
    mocks.readSipaFundingStatus.mockResolvedValue({ balance: 0n, fee: 100n, sweepable: false })

    await syncSipaDeposits(deps)

    expect(store.records.get(SIPA_A)).toMatchObject({
      messageSecret: SECRET_A.toString(),
      recipientHash: "0xexistinghash",
      recoveryAddress: "0xexistingrecovery",
    })
  })

  it("leaves a fully-populated existing record untouched by the backfill", async () => {
    const store = makeStore()
    store.records.set(SIPA_A, {
      phase: "broadcast",
      messageSecret: "0xoldsecret",
      recipientHash: "0xoldhash",
      recoveryAddress: "0xoldrecovery",
    })
    const { deps } = makeDeps(store)
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([])
    mocks.readSipaFundingStatus.mockResolvedValue({ balance: 0n, fee: 100n, sweepable: false })

    await syncSipaDeposits(deps)

    expect(store.upsert).not.toHaveBeenCalledWith(
      SIPA_A,
      expect.objectContaining({ messageSecret: expect.anything() }),
      expect.anything(),
    )
    expect(store.records.get(SIPA_A)).toMatchObject({
      messageSecret: "0xoldsecret",
      recipientHash: "0xoldhash",
      recoveryAddress: "0xoldrecovery",
    })
  })

  it("fails fast on a staging-shaped tuple (no SIPA surface)", async () => {
    const { deps } = makeDeps()
    const tuple = { ...TUPLE, pool: undefined } as unknown as OxideEnvTuple
    await expect(syncSipaDeposits({ ...deps, tuple })).rejects.toThrow(/SIPA surface/)
  })

  it("reconciles a deposit the PXE already holds instead of wedging the SIPA's later sweeps", async () => {
    const { deps, store, tokenService } = makeDeps()
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([
      { index: 7n, amount: 990_000n, blockNumber: 1n, txHash: TX_HASH },
      { index: 9n, amount: 500_000n, blockNumber: 2n, txHash: TX_HASH },
    ])
    // index 7 was claimed before the store write landed (crash) — the
    // contract rejects the retry; index 9 must still claim.
    tokenService.claimSweptDeposit
      .mockRejectedValueOnce(new Error("Assertion failed: deposit already stored"))
      .mockResolvedValueOnce(undefined)

    const result = await syncSipaDeposits(deps)

    expect(result).toMatchObject({ reconciled: 1, claimed: 1, failed: 0 })
    expect(store.records.get(SIPA_A)).toMatchObject({
      phase: "claimed",
      claimedInboxIndexes: ["7", "9"],
    })
  })

  it("isolates a failing sweep so the SIPA's other sweeps still claim", async () => {
    const { deps, store, tokenService } = makeDeps()
    mocks.fetchSipaNotes.mockResolvedValue([note(SECRET_A)])
    mocks.readSweepEvents.mockResolvedValue([
      { index: 7n, amount: 990_000n, blockNumber: 1n, txHash: TX_HASH },
      { index: 9n, amount: 500_000n, blockNumber: 2n, txHash: TX_HASH },
    ])
    // index 7's message key is unreadable this run (rpc trouble); 9 claims.
    mocks.readDepositMessageKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(fr(`0x${"0a".repeat(32)}`))

    const result = await syncSipaDeposits(deps)

    expect(result).toMatchObject({ claimed: 1, failed: 1 })
    expect(tokenService.claimSweptDeposit).toHaveBeenCalledTimes(1)
    expect(store.records.get(SIPA_A)).toMatchObject({ claimedInboxIndexes: ["9"] })
  })
})
