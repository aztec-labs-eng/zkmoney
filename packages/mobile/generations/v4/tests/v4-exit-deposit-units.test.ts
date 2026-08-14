/**
 * Regression guard for the deposit leg of the REAL v4 exit runtime.
 *
 * Every other deposit test drives MigrationService or fakes the realm seam, which is how a
 * runtime that never read `args.depositCandidates` shipped — the field is optional, so the
 * drop was silent and the record still reached `done`. This boots the actual
 * `sdk-mobile-v4/src/exitRuntime.js` and asserts a deposit candidate becomes an exit unit
 * with real `Pool.processWithdrawals` calldata.
 *
 * Fast and unconditional (no harness, no chain): the wallet/PXE/node/portal/TEE/oxide-builder
 * boundaries are faked, the runtime itself is not. It lives here rather than in wallet-mobile
 * because exitRuntime's @aztec/@oxide/@obsidion imports must resolve into this snapshot's
 * install — see the resolver alias in vitest.config.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { TxHash } from "@aztec/stdlib/tx"
import { deriveKeys } from "@aztec/stdlib/keys"
// Unmocked on purpose: the expected claim nullifier is recomputed with the REAL oxide hash, so a
// runtime that derives it from the wrong preimage fails here instead of passing a length check.
import { computeClaimMessageHash, computeClaimMessageNullifier } from "@oxide/oxide-lib/hash.js"

const PORTAL_ADDRESS = "0x" + "11".repeat(20)
const POOL_ADDRESS = "0x" + "22".repeat(20)
const UNDERLYING_ADDRESS = "0x" + "33".repeat(20)
const SUBSIDY_MANAGER = "0x" + "44".repeat(20)
const L1_RECIPIENT = "0x" + "55".repeat(20)

const tokenAddress = AztecAddress.fromBigInt(0x7777n)
const l2PortalAddress = AztecAddress.fromBigInt(0x8888n)
const accountAddress = AztecAddress.fromBigInt(0x9999n)

// Spent-nullifier set the fake portal answers from; the test drives it.
let spentNullifiers: Set<string>

const fakePortal = {
  address: EthAddress.fromString(PORTAL_ADDRESS),
  getChainId: () => 31337,
  getL2Portal: async () => l2PortalAddress,
  getRollupVersion: async () => 4,
  // Non-zero: the portal IS frozen, so the runtime resolves an anchor and clamps the node.
  getFreezeArchive: async () => new Fr(0xabcdefn),
  getPool: async () => EthAddress.fromString(POOL_ADDRESS),
  getUnderlying: async () => EthAddress.fromString(UNDERLYING_ADDRESS),
  isRefundNullifierSpent: async (n: { toString(): string }) => spentNullifiers.has(n.toString()),
}

// Answer of the frozen-tree claim-nullifier lookup: a witness means the deposit was claimed on
// L2 before the freeze (benign), undefined means it never was.
let claimWitness: unknown = undefined
let accountBalance = 0n
let syncedNotes: unknown[] = []
const withdrawSimulation = vi.fn(async () => {
  throw new Error("No L1 to L2 message found for message hash 0xstale")
})
const syncContractNotes = vi.fn(async () => syncedNotes)
const accountNullifierKey = (await deriveKeys(new Fr(0x424242n))).masterNullifierHidingKey

const fakeNode = {
  getBlockNumber: async () => 42,
  getProvenBlockNumber: async () => 42,
  getBlockByArchive: async () => ({
    number: 42,
    checkpointNumber: 7,
    hash: async () => new Fr(0x1234n),
  }),
  getCheckpoints: async () => [],
  getContract: async () => ({ address: tokenAddress }),
  getNullifierMembershipWitness: async () => claimWitness,
  getTxEffect: async () => ({ l2BlockNumber: 40 }),
}

// The oxide refund-request builder's output, wrapped verbatim by the runtime's
// Pool.processWithdrawals encoding.
const REFUND_REQUEST = {
  processData: "0xdeadbeef",
  subsidyContext: {
    operationSelector: "0x12345678",
    epochNumber: 1n,
    checkpointNumber: 7n,
    messageLeafIndex: 0n,
    pathLength: 0n,
    tip: 0n,
    policyData: "0x",
  },
}
const buildFrozenDeposit = vi.fn(async () => REFUND_REQUEST)
const buildUnprocessedDeposit = vi.fn(async () => REFUND_REQUEST)

// Hoisted so the mock factory below can install it while the spec body still
// reads it — the runtime's ContractService call is the only executable check on
// exitRuntime.js, which is hand-written and not typechecked.
const { getInstanceSpy } = vi.hoisted(() => ({ getInstanceSpy: vi.fn() }))

vi.mock("@aztec/pxe/config", () => ({ getPXEConfig: () => ({}) }))
vi.mock("@aztec/ethereum/client", () => ({ createExtendedL1Client: () => ({}) }))
vi.mock("@aztec/aztec.js/node", () => ({ createAztecNodeClient: () => fakeNode }))
vi.mock("@aztec/aztec.js/contracts", () => ({
  Contract: {
    at: async () => ({
      address: tokenAddress,
      methods: {
        balance_of_private: () => ({ simulate: async () => ({ result: accountBalance }) }),
        withdraw: () => ({ with: () => ({ simulate: withdrawSimulation }) }),
      },
    }),
  },
}))
vi.mock("@obsidion/contracts", () => ({ NodeContractServiceStorage: class {} }))
vi.mock("@obsidion/sdk-impl-v4", () => {
  const wallet = {
    pxe: { registerContract: async () => {}, syncContractNotes },
    createObsidionAccount: async () => ({
      getAddress: () => accountAddress,
      getCompleteAddress: () => ({}),
      makeSpendMetadataResolver: async () => async () => ({
        masterNullifierHidingKey: accountNullifierKey,
      }),
    }),
  }
  return {
    ObsidionWallet: { create: async () => wallet },
    ObsidionAlphaTestWallet: { create: async () => wallet },
    ContractService: {
      getInstance: (...args: unknown[]) => {
        getInstanceSpy(...args)
        return {
          getContractAddress: async () => tokenAddress,
          getArtifactForContract: async () => ({ name: "AssertedToken" }),
        }
      },
    },
    DEFAULT_CONTRACTS: { assertedToken: "assertedToken" },
    PaylinkService: class {},
    derivePaylinkKeys: async () => ({}),
    registerPaylinkContractWithKeys: async () => {},
  }
})
vi.mock("@obsidion/sdk-impl-v4/dist/services/paylink/paylinkSpendMetadata.js", () => ({
  makePaylinkSpendMetadataResolver: () => async () => ({}),
}))
vi.mock("@oxide/l1-contracts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  OxidePortalContract: class {
    constructor() {
      return fakePortal
    }
  },
}))
vi.mock("@oxide/oxide-client/remote_signer.js", () => ({
  RemoteTeeSigner: { connect: async () => ({}) },
}))
// Spread the original: a renamed/dropped upstream builder must break this guard, not silently
// leave the runtime importing undefined.
vi.mock("@oxide/oxide-client/atlatl/process_refund_requests.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildProcessRefundFrozenNotesRequest: async () => REFUND_REQUEST,
  buildProcessRefundFrozenDepositRequest: buildFrozenDeposit,
  buildProcessRefundUnprocessedDepositRequest: buildUnprocessedDeposit,
}))

// @ts-expect-error — v4-realm JS module reached by relative path (see file header).
const { createV4ExitRuntime } = await import("../../../obsidion/sdk-mobile-v4/src/exitRuntime.js")

const candidate = (i: number, amount: string) => ({
  sipaAddress: "0x" + String(i).repeat(40),
  messageSecret: new Fr(100n + BigInt(i)).toString(),
  messageKey: new Fr(200n + BigInt(i)).toString(),
  messageLeafIndex: String(i),
  amount,
  inboxSiblingPath: [new Fr(300n + BigInt(i)).toString()],
})

const DEPOSITS = [candidate(1, "1500"), candidate(2, "2500")]

type Candidate = ReturnType<typeof candidate>

/** The claim nullifier the runtime must derive for `d` — recomputed independently, real hash. */
const expectedNullifier = async (d: Candidate) =>
  (
    await computeClaimMessageNullifier(
      l2PortalAddress,
      computeClaimMessageHash(
        {
          l1Portal: EthAddress.fromString(PORTAL_ADDRESS),
          l1ChainId: 31337,
          l2Portal: l2PortalAddress,
          rollupVersion: 4,
        },
        {
          messageSecret: Fr.fromString(d.messageSecret),
          recipient: accountAddress,
          amount: BigInt(d.amount),
          messageLeafIndex: new Fr(BigInt(d.messageLeafIndex)),
        },
      ),
    )
  ).toString()

const boot = (depositCandidates: unknown[]) =>
  createV4ExitRuntime({
    nodeUrl: "http://node.invalid",
    l1RpcUrl: "http://l1.invalid",
    l1ChainId: 31337,
    dataDirectory: "/tmp/v4exit-test",
    secretKey: new Fr(0x424242n).toString(),
    exitSubsidyManager: SUBSIDY_MANAGER,
    authProvider: {},
    enclaveUrl: "http://enclave.invalid",
    portalAddress: PORTAL_ADDRESS,
    isTestAccount: true,
    prover: {},
    store: {},
    simulator: {},
    network: "sandbox",
    contractOptions: {},
    contractServiceVersion: "0.0.2",
    depositCandidates,
  })

describe("v4 exit runtime — deposit units", () => {
  beforeEach(() => {
    spentNullifiers = new Set()
    claimWitness = undefined
    accountBalance = 0n
    syncedNotes = []
    withdrawSimulation.mockClear()
    syncContractNotes.mockClear()
    buildFrozenDeposit.mockClear()
    buildUnprocessedDeposit.mockClear()
    getInstanceSpy.mockClear()
  })

  it("builds the frozen ContractService with six arguments", async () => {
    await boot([DEPOSITS[0]])

    // exitRuntime.js is hand-written and excluded from the package typecheck, so
    // this is the only check on the argument list it passes into the frozen
    // stack, which supplies its own registry default.
    expect(getInstanceSpy).toHaveBeenCalled()
    expect(getInstanceSpy.mock.calls[0]).toHaveLength(6)
  })

  it("does not let a stale unclaimed-deposit capsule block independent exit units", async () => {
    accountBalance = 1500n
    const runtime = await boot([DEPOSITS[0]])

    await expect(runtime.enumerateFrozenNotes()).resolves.toEqual({
      noteCount: 1,
      totalAmount: "1500",
    })
    expect(syncContractNotes).toHaveBeenCalledWith(tokenAddress, [accountAddress], {
      owner: accountAddress,
    })
    expect(withdrawSimulation).not.toHaveBeenCalled()
  })

  it("enumerates settled account notes directly from the PXE note store", async () => {
    syncedNotes = [
      {
        owner: accountAddress,
        note: {
          items: [new Fr(700), new Fr(2), new Fr(11), new Fr(12), new Fr(13), new Fr(14)],
        },
        storageSlot: new Fr(7),
        noteNonce: new Fr(99),
        noteHash: new Fr(555),
        txHash: TxHash.fromField(new Fr(123)),
      },
    ]
    const runtime = await boot([])

    await expect(runtime.enumerateFrozenNotes()).resolves.toEqual({
      noteCount: 1,
      totalAmount: "700",
    })
    await expect(runtime.unitOutcomes()).resolves.toContainEqual(
      expect.objectContaining({ key: "account", outcome: "exited", amount: "700" }),
    )
    expect(withdrawSimulation).not.toHaveBeenCalled()
  })

  it("materializes one exit unit per deposit candidate", async () => {
    const runtime = await boot(DEPOSITS)

    const enumeration = await runtime.enumerateFrozenNotes()
    expect(enumeration.noteCount).toBe(DEPOSITS.length)
    expect(enumeration.totalAmount).toBe("4000")

    const outcomes = await runtime.unitOutcomes()
    const deposits = outcomes.filter((o: { kind: string }) => o.kind === "deposit")
    expect(deposits).toHaveLength(DEPOSITS.length)
    expect(deposits.map((o: { key: string }) => o.key)).toEqual([
      `${DEPOSITS[0].sipaAddress}:1`,
      `${DEPOSITS[1].sipaAddress}:2`,
    ])
    expect(deposits.every((o: { outcome: string }) => o.outcome === "exited")).toBe(true)
    expect(deposits.map((o: { amount: string }) => o.amount)).toEqual(["1500", "2500"])
    expect(deposits.every((o: { landed: boolean }) => o.landed)).toBe(false)
  })

  it("emits Pool calldata for a deposit unit", async () => {
    const runtime = await boot(DEPOSITS)
    const payload = await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })

    expect(payload.unitKey).toBe(`${DEPOSITS[0].sipaAddress}:1`)
    expect(payload.target.toLowerCase()).toBe(POOL_ADDRESS)
    expect(payload.amount).toBe("1500")
    expect(payload.nullifiers).toEqual([await expectedNullifier(DEPOSITS[0])])
    expect(payload.calldata).toMatch(/^0x[0-9a-f]{100,}$/)
    expect(buildFrozenDeposit).toHaveBeenCalledTimes(1)
    // The descriptor must reach the builder unshuffled — a mis-mapped field proves a deposit
    // nobody made.
    expect(buildFrozenDeposit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        amount: 1500n,
        messageLeafIndex: 1n,
        messageSecret: Fr.fromString(DEPOSITS[0].messageSecret),
        messageKey: Fr.fromString(DEPOSITS[0].messageKey),
        l1Recipient: EthAddress.fromString(L1_RECIPIENT),
      }),
    )
    expect(buildUnprocessedDeposit).not.toHaveBeenCalled()

    // Skipping the first unit advances to the second — one deposit is one operation.
    const next = await runtime.nextExitPayload({
      l1Recipient: L1_RECIPIENT,
      skipUnitKeys: [payload.unitKey],
    })
    expect(next.unitKey).toBe(`${DEPOSITS[1].sipaAddress}:2`)
  })

  it("reports a deposit whose claim nullifier is spent as landed", async () => {
    const runtime = await boot(DEPOSITS)
    // Only the EXACT expected nullifiers are spent — a runtime deriving any other value reads
    // un-landed here.
    for (const d of DEPOSITS) spentNullifiers.add(await expectedNullifier(d))

    const outcomes = await runtime.unitOutcomes()
    const deposits = outcomes.filter((o: { kind: string }) => o.kind === "deposit")
    expect(deposits.every((o: { landed: boolean }) => o.landed)).toBe(true)
    expect(await runtime.withdrawalLanded()).toBe(true)
    expect(await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })).toBeNull()
  })

  it("falls back to the unprocessed flavor when the message has no membership witness", async () => {
    buildFrozenDeposit.mockRejectedValueOnce(
      new Error("No L1 to L2 message found for message hash 0x0063"),
    )
    const runtime = await boot([DEPOSITS[0]])

    const payload = await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })
    expect(payload.unitKey).toBe(`${DEPOSITS[0].sipaAddress}:1`)
    expect(buildUnprocessedDeposit).toHaveBeenCalledTimes(1)
  })

  // The runtime is a process-wide memo: a transient mask that outlives its round makes every
  // later retry skip the deposit while still reporting "transient" — attempts burn, nothing is
  // rebuilt.
  it("re-attempts a transiently masked deposit on the next round", async () => {
    buildFrozenDeposit.mockRejectedValueOnce(new Error("enclave unreachable"))
    const runtime = await boot([DEPOSITS[0]])

    expect(await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })).toBeNull()
    const masked = (await runtime.unitOutcomes()).find((o: { kind: string }) => o.kind === "deposit")
    expect(masked).toMatchObject({ outcome: "empty", reason: "transient" })

    const payload = await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })
    expect(payload.unitKey).toBe(`${DEPOSITS[0].sipaAddress}:1`)
    expect(buildFrozenDeposit).toHaveBeenCalledTimes(2)
    const retried = (await runtime.unitOutcomes()).find(
      (o: { kind: string }) => o.kind === "deposit",
    )
    expect(retried).toMatchObject({ outcome: "exited", reason: undefined })
  })

  // Positive on-chain evidence (claim nullifier already in the frozen tree) — settled, never
  // retried, and the write-off is named rather than silent.
  it("masks a deposit claimed before the freeze as benign and never re-attempts it", async () => {
    claimWitness = { index: 0n }
    buildFrozenDeposit.mockRejectedValueOnce(new Error("enclave unreachable"))
    const runtime = await boot([DEPOSITS[0]])

    expect(await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })).toBeNull()
    const outcome = (await runtime.unitOutcomes()).find((o: { kind: string }) => o.kind === "deposit")
    expect(outcome).toMatchObject({ outcome: "empty", reason: "already-claimed" })

    expect(await runtime.nextExitPayload({ l1Recipient: L1_RECIPIENT })).toBeNull()
    expect(buildFrozenDeposit).toHaveBeenCalledTimes(1)
  })
})
