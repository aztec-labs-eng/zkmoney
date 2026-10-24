// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { keccak256, toHex, zeroHash, type Address, type Hex } from "viem"
import { CANONICAL_ENTRY_POINT_V08, userRecordStateHash } from "@oxide/l1-contracts"
import type { RecordUpdateResult } from "@oxide/oxide-client/record_update.js"
import {
  MetadataMigrationService,
  type MetadataMigrationServiceOptions,
} from "../../../sdk/src/services/MetadataMigrationService.js"
import {
  FrozenMetadataMigrationSource,
  type FrozenMigrationRuntime,
  type FrozenRefundCandidate,
} from "../../../sdk/src/services/FrozenMetadataMigrationSource.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipaSelfResolve.js"
import { computeStealthRecipientHash } from "../../../sdk/src/services/sipaStealth.js"
import { selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import type { ExecutorCall } from "@oxide/oxide-lib/executor.js"
import { decodeMigrationPayload } from "@oxide/oxide-lib/migration_executor.js"

// Real wallet codecs, record update, bootstrap assembly, source adapter and durable driver. Contract
// responses, the record update's L1 result and source proofs are synthetic.
const chain = vi.hoisted(() => ({
  recurring: false,
  attestation: false,
  recordResult: { status: "not-run", nonceUsed: false } as RecordUpdateResult,
  /** The SIPAs whose every sweep the deposit rail has claimed. */
  received: new Set<string>(),
  subscribe: vi.fn(async (args) => ({ calls: args.innerCalls, gate: args.gate })),
  sponsor: vi.fn(async (args) => ({ calls: args.innerCalls })),
}))
vi.mock("../../../sdk/src/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSubscribePayload: chain.subscribe,
  buildClaimSponsorPayload: chain.sponsor,
}))
vi.mock("../../../sdk/src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))
vi.mock("../../../sdk/src/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => (chain.recurring ? 10 : 0),
  hasClaimFpcSubscription: async () => chain.recurring,
}))
vi.mock("@oxide/oxide-client/record_update.js", async (original) => ({
  ...(await original<typeof import("@oxide/oxide-client/record_update.js")>()),
  readRecordUpdateResult: async () => chain.recordResult,
}))
vi.mock("../../../sdk/src/services/registrationMessage.js", () => ({
  registrationInbox: () => ({}),
  findRegistrationMessage: async () =>
    chain.attestation ? { status: "ready", leafIndex: 3n } : undefined,
}))
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address
const field = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
const UNIT = 10n ** 17n
const token = addr(50),
  depositSipa = addr(61),
  sourcePortal = addr(70),
  depositSubsidy = addr(71),
  migration = { executor: addr(74), subsidy: addr(75), payoutToken: token }

function fixture() {
  const destination = {
    chainId: 31337n,
    rollupVersion: 60001n,
    nameRegistry: addr(1),
    metadataRegistry: addr(2),
    controller: addr(3),
    factory: addr(4),
    forwardingTable: addr(73),
    portal: addr(5),
    namePortal: addr(7),
    token,
    depositSubsidy,
    operationExecutor: addr(72),
  }
  const user = AztecAddress.fromStringUnsafe(field(12)),
    fpcAddress = AztecAddress.fromStringUnsafe(field(14))
  const resolver = new SipaSelfResolver(selfSipaResolverKeys(new Fr(123n)))
  const record = {
    l2Address: field(12),
    rollupVersion: 60001n,
    publicKey: resolver.userPublicKey,
    resolverOperator: addr(13),
  }
  const passkey = { qx: field(20), qy: field(21) }
  const state = {
    hash: zeroHash as Hex,
    registry: destination.metadataRegistry,
    bootstrapSpent: false,
    included: false,
    nonce: 0n,
  }
  const readContract = vi.fn(
    async ({ functionName, args }: { functionName: string; args?: any[] }) => {
      switch (functionName) {
        case "accountMetadataRegistry":
          return state.registry
        case "registrationController":
          return destination.controller
        case "implementationFor":
          return addr(8)
        case "NAME_REGISTRY":
          return destination.nameRegistry
        case "getAuthKeys":
          return [{ key: passkey, metadata: "0x" }]
        case "getNonce":
          return state.nonce
        case "getUserOpHash":
          return keccak256(toHex(`${args![0].callData}/${args![0].nonce}`))
        case "nameOf":
          return field(9)
        case "bootstrapOwner":
          return addr(10)
        case "metadataStateHash":
          return state.hash
        case "predictSIPA":
          return depositSipa
        // The deposit subsidy deploys and sweeps the SIPA it derives from these.
        case "PORTAL":
          return destination.portal
        case "SIPA_FACTORY":
          return destination.factory
        case "ROLLUP_VERSION":
          return destination.rollupVersion
        default:
          throw new Error(`Unexpected destination read ${functionName}`)
      }
    },
  )
  const client = {
    getChainId: async () => 31337,
    getBlockNumber: async () => 1n,
    readContract,
    getCode: async () => "0x",
    call: vi.fn(async () => ({})),
  }
  const sends: any[] = []
  const wallet = {
    node: {
      getNodeInfo: vi.fn(async () => ({
        rollupVersion: 60001,
        l1ContractAddresses: {
          rollupAddress: EthAddress.fromString(addr(90)),
          inboxAddress: EthAddress.fromString(addr(91)),
        },
      })),
      findLeavesIndexes: async () => [state.bootstrapSpent ? { index: 1n } : undefined],
      getTxReceipt: async () =>
        state.included
          ? { status: TxStatus.PROVEN, executionResult: TxExecutionResult.SUCCESS }
          : { status: TxStatus.DROPPED },
    },
    sendTx: vi.fn(async (payload, options) => {
      await options.onTxHash(field(80 + sends.length))
      sends.push(payload)
      return { txHash: field(79 + sends.length) }
    }),
  }
  const calls = {
    methods: new Proxy(
      {},
      {
        get:
          (_target, name: string) =>
          (...args: any[]) => ({ request: async () => ({ calls: [{ name, args }] }) }),
      },
    ),
  }
  const spent = new Set<string>()
  const candidates: FrozenRefundCandidate[] = [
    { id: "first", amount: String(30n * UNIT), kind: "note" },
    { id: "last", amount: String(20n * UNIT), kind: "note" },
  ]
  const runtime: FrozenMigrationRuntime = {
    identity: JSON.stringify({
      rollup: addr(92),
      rollupVersion: 50001,
      portal: sourcePortal,
      generation: "source-test-runtime",
    }),
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxNotesPerBatch: 1,
      maxBatchAmount: 1000n * UNIT,
      candidates: candidates.filter((c) => !spent.has(c.id)),
    })),
    build: vi.fn(async ({ ids }, _executorCall: ExecutorCall) => ({
      amount: BigInt(candidates.find((c) => c.id === ids[0])!.amount),
      operation: {
        target: EthAddress.fromString(sourcePortal),
        payoutToken: EthAddress.fromString(token),
        calldata: Buffer.from(field(ids[0] === "first" ? 100 : 101).slice(2), "hex"),
        condition: L1OperationCondition.immediate(),
      },
    })),
    refunded: vi.fn(async (ids: string[]) => ids.every((id) => spent.has(id))),
  }
  const batches = new Map<string, MigrationFundingBatch>()
  const tokenService = { ensureSweptDeposit: vi.fn(async () => {}) }
  const received = async (sipa: string) => chain.received.has(sipa)
  const registered = { user, fpcAddress, railId: 2, policy: {}, fpcArtifact: {} }
  const makeSource = () =>
    new FrozenMetadataMigrationSource({
      runtime,
      migration,
      destinationAsset: token,
      client,
      wallet,
      destination,
      owner: addr(11),
      selfResolver: resolver,
      token: calls,
      tokenService,
      broadcaster: calls,
      registered,
      received,
      batches: {
        get: async (id: string) => structuredClone(batches.get(id)),
        set: async (id: string, batch: MigrationFundingBatch) => {
          batches.set(id, structuredClone(batch))
        },
      },
    } as unknown as ConstructorParameters<typeof FrozenMetadataMigrationSource>[0])
  const signRecordUpdate = vi.fn(async () => ({
    r: field(1),
    s: field(2),
    challengeIndex: 23n,
    typeIndex: 1n,
    authenticatorData: field(3),
    clientDataJSON: "{}",
  }))
  const options = {
    client,
    wallet,
    destination,
    owner: addr(11),
    record,
    selfResolver: resolver,
    token: calls,
    broadcaster: calls,
    tokenService,
    bootstrap: { ...registered, railId: 1 },
    registered,
    received,
    nameClaim: async () => ({ kind: "nameClaim" }),
    registrationKeyProof: () => ({} as never),
    recordPasskey: passkey,
    signRecordUpdate,
  }
  let raw: string | null = null
  const storage = {
    getItem: async () => raw,
    setItem: async (_key: string, value: string) => {
      raw = value
    },
  }
  const make = () => {
    const source = makeSource()
    const service = new MetadataMigrationService({
      ...options,
      source,
    } as unknown as MetadataMigrationServiceOptions)
    return {
      source,
      service,
      controller: new MetadataMigrationController(storage, service, "future-rollup"),
    }
  }
  return {
    ...make(),
    make,
    state,
    options,
    runtime,
    batches,
    spent,
    candidates,
    sends,
    tokenService,
    signRecordUpdate,
    readContract,
    wallet,
    user,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  chain.recurring = chain.attestation = false
  chain.recordResult = { status: "not-run", nonceUsed: false }
  chain.received.clear()
})

describe("inter-rollup wallet behavior against a synthetic future destination", () => {
  it("restarts through the record update, subscription and direct deposits", async () => {
    const f = fixture()
    let { controller } = f
    // What the quote says moves is what the run refunds below: both notes.
    const quoted = await f.service.quote()
    expect(quoted).toMatchObject({ movable: 50n * UNIT, stranded: 0n, waiting: 0n, batches: 2 })
    expect(quoted.approvals).toBe(3)
    await controller.advance(true)
    expect(controller.getSnapshot()?.error).toBeUndefined()
    expect(f.signRecordUpdate).toHaveBeenCalledTimes(1)
    expect(f.signRecordUpdate).toHaveBeenCalledWith(expect.any(String), zeroHash)
    // Both batches are proven to the migration executor before anything is sent, each under its own
    // deposit address's commitment, with no tip.
    expect(f.runtime.build).toHaveBeenCalledTimes(2)
    const proven = vi.mocked(f.runtime.build).mock.calls.map(([{ ids }, call]) => {
      expect(call.executor.toString()).toBe(migration.executor)
      const payload = decodeMigrationPayload(call.userPayload)
      expect(payload.relayerTip).toBe(0n)
      return [ids[0], payload.recipientCommitment.toString()]
    })
    expect(proven.map(([id]) => id).sort()).toEqual(["first", "last"])
    expect(new Set(proven.map(([, commitment]) => commitment)).size).toBe(2)
    const { update } = JSON.parse(
      JSON.parse(controller.getSnapshot()!.plan!).recordUpdate,
      (_, v) => (v && typeof v === "object" && "bigint" in v ? BigInt(v.bigint) : v),
    )
    expect(update).toMatchObject({
      owner: addr(11),
      metadataRegistry: addr(2),
      rollupVersion: 60001n,
      namePortal: addr(7),
      namePortalRecipient: field(14),
      record: f.options.record,
    })
    // The bootstrap broadcasts the record update alone, through the EntryPoint.
    expect(f.sends).toHaveLength(1)
    expect(f.sends[0].gate.kind).toBe("nameClaim")
    expect(f.sends[0].calls.map((call: any) => call.name)).toEqual([
      expect.stringContaining("broadcast_l1_operation"),
    ])
    expect(f.sends[0].calls[0].args[0].toString()).toBe(CANONICAL_ENTRY_POINT_V08.toLowerCase())
    controller = f.make().controller
    await controller.load()
    await controller.advance()
    expect(f.sends).toHaveLength(1)
    f.state.included = f.state.bootstrapSpent = true
    await controller.advance()
    expect(controller.getSnapshot()?.phase).toBe("awaitingMessages")
    // Nothing is refunded until the record update ran.
    expect(chain.sponsor).not.toHaveBeenCalled()
    expect((await f.service.quote({ registrationSettled: true })).approvals).toBe(2)
    f.state.hash = userRecordStateHash(f.options.record)
    chain.recordResult = {
      status: "succeeded",
      txHash: field(300),
      notification: { key: field(301), index: 3n },
      recordHeld: true,
    }
    await controller.advance()
    expect(f.sends).toHaveLength(1) // The record alone cannot activate registration.
    chain.attestation = true
    await controller.advance()
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].gate.kind).toBe("registration")
    controller = f.make().controller
    await controller.load()
    await controller.advance()
    expect(f.sends).toHaveLength(2)
    chain.recurring = true
    await controller.advance()
    expect(controller.getSnapshot()?.phase).toBe("recovering")
    // Each batch: its refund through the migration subsidy, and its deposit address's event. The
    // executor deposits under the address's commitment, so nothing deploys or sweeps the address.
    expect(f.sends).toHaveLength(4)
    for (const send of f.sends.slice(2)) {
      expect(send.calls.map((call: any) => call.name)).toEqual([
        expect.stringContaining("broadcast_l1_operation"),
        "notify_sipa_recipient",
      ])
      expect(send.calls[0].args[0].toString()).toBe(migration.subsidy)
      expect(send.calls[1].args[2]).toBe(true)
      const announced = await computeStealthRecipientHash(send.calls[1].args[1], f.user)
      expect(proven.map(([, commitment]) => commitment)).toContain(announced.toString())
    }
    expect(chain.sponsor).toHaveBeenCalledTimes(2)
    expect(f.signRecordUpdate).toHaveBeenCalledTimes(1)
    f.spent.add("first")
    f.spent.add("last")
    controller = f.make().controller
    await controller.load()
    await controller.advance()
    // Every planned batch is sent; source spentness is not a receipt.
    expect(controller.getSnapshot()?.phase).toBe("arriving")
    expect(f.sends).toHaveLength(4)
    chain.received.add(depositSipa)
    await controller.advance()
    await controller.advance()
    expect(controller.getSnapshot()).toMatchObject({ phase: "done", allowance: "registered" })
    // The rail claims; the migration only reads.
    expect(f.tokenService.ensureSweptDeposit).not.toHaveBeenCalled()
    expect(f.batches.get("remaining-0")?.received).toBe(true)
    expect(f.readContract.mock.calls.some(([call]) => call.functionName === "userRecords")).toBe(
      false,
    )
    // The proof runtime has no transaction submission API; every send uses the destination.
    expect(f.wallet.sendTx).toHaveBeenCalledTimes(4)
    const refunded = new Set(vi.mocked(f.runtime.build).mock.calls.flatMap(([batch]) => batch.ids))
    const amount = (id: string) => BigInt(f.candidates.find((c) => c.id === id)!.amount)
    expect([...refunded].reduce((sum, id) => sum + amount(id), 0n)).toBe(quoted.movable)
  })

  it("proves every batch up front and sends them in one pass when the record is already current", async () => {
    const f = fixture()
    f.state.hash = userRecordStateHash(f.options.record)
    chain.recurring = true
    expect((await f.service.quote()).approvals).toBe(2)
    await f.controller.advance(true)
    expect(f.controller.getSnapshot()?.error).toBeUndefined()
    expect(f.controller.getSnapshot()?.phase).toBe("recovering")
    expect(f.runtime.build).toHaveBeenCalledTimes(2)
    expect(f.sends).toHaveLength(2)
    expect(f.signRecordUpdate).not.toHaveBeenCalled()
    expect(JSON.parse(f.controller.getSnapshot()!.plan!).recordUpdate).toBeUndefined()
  })

  it("moves a batch of one unit, migrated or not, reading no deposit fee", async () => {
    const f = fixture()
    f.candidates.splice(0, 2, { id: "deposit", amount: String(1n), kind: "frozen-deposit" })
    expect(await f.service.movable()).toBe(true)
    f.state.hash = userRecordStateHash(f.options.record)
    chain.recurring = true
    expect(await f.service.movable()).toBe(true)
  })

  it("stops before any refund when the record update failed or was replaced", async () => {
    for (const result of [
      { status: "failed", txHash: field(300), revertReason: "0x" },
      { status: "not-run", nonceUsed: true },
      {
        status: "succeeded",
        txHash: field(300),
        notification: { key: field(301), index: 3n },
        recordHeld: false,
      },
    ] as RecordUpdateResult[]) {
      chain.recordResult = { status: "not-run", nonceUsed: false }
      const f = fixture()
      await f.controller.advance(true)
      f.state.included = f.state.bootstrapSpent = true
      chain.attestation = true
      await f.controller.advance()
      expect(f.controller.getSnapshot()?.phase).toBe("awaitingMessages")
      chain.recordResult = result
      await f.controller.advance()
      expect(f.controller.getSnapshot()).toMatchObject({
        phase: "needsAttention",
        halt: "reverted",
      })
      expect(f.sends).toHaveLength(1)
    }
  })

  it("keeps importing sent batches once sponsorship is active, whatever the record holds", async () => {
    const f = fixture()
    await f.controller.advance(true)
    f.state.included = f.state.bootstrapSpent = true
    f.state.hash = userRecordStateHash(f.options.record)
    chain.recordResult = {
      status: "succeeded",
      txHash: field(300),
      notification: { key: field(301), index: 3n },
      recordHeld: true,
    }
    chain.attestation = true
    await f.controller.advance()
    chain.recurring = true
    await f.controller.advance()
    expect(f.controller.getSnapshot()?.phase).toBe("recovering")
    // Another record lands after the refunds went out.
    f.state.hash = field(500)
    chain.recordResult = { ...chain.recordResult, recordHeld: false }
    f.spent.add("first")
    f.spent.add("last")
    chain.received.add(depositSipa)
    await f.controller.advance()
    await f.controller.advance()
    expect(f.controller.getSnapshot()).toMatchObject({ phase: "done" })
  })

  it("rejects a destination node mismatch before signing or source proving", async () => {
    const f = fixture()
    f.wallet.node.getNodeInfo.mockResolvedValue({ rollupVersion: 50001 } as never)
    await expect(f.service.prepare()).rejects.toThrow("different destination rollup")
    expect(f.signRecordUpdate).not.toHaveBeenCalled()
    expect(f.runtime.build).not.toHaveBeenCalled()
  })
  it("rejects a changed registry before publishing a prepared record update", async () => {
    const f = fixture()
    const plan = await f.service.prepare()
    f.state.registry = addr(200)
    await expect(f.service.broadcast(plan, vi.fn())).rejects.toThrow(
      "registry or controller changed",
    )
    expect(f.sends).toHaveLength(0)
  })
  it("rejects a saved record update once the account sent another operation", async () => {
    const f = fixture()
    const plan = await f.service.prepare()
    f.state.nonce = 1n
    await expect(f.make().service.broadcast(plan, vi.fn())).rejects.toThrow("another operation")
    expect(f.sends).toHaveLength(0)
  })
  it("rejects a saved record update once the record changed", async () => {
    const f = fixture()
    const plan = await f.service.prepare()
    f.state.hash = field(500)
    await expect(f.make().service.broadcast(plan, vi.fn())).rejects.toThrow("record changed")
    expect(f.sends).toHaveLength(0)
  })
  it("does not use a new registry to renew the spent bootstrap allowance", async () => {
    const f = fixture()
    f.state.bootstrapSpent = true
    await f.controller.advance(true)
    expect(f.controller.getSnapshot()?.error).toContain("allowance is already spent")
    expect(f.sends).toHaveLength(0)
  })
  it("rejects a saved plan when the destination metadata coordinates change", async () => {
    const f = fixture()
    const plan = await f.service.prepare()
    f.options.record.resolverOperator = addr(200)
    await expect(f.make().service.broadcast(plan, vi.fn())).rejects.toThrow(
      "account or deployment changed",
    )
    expect(f.sends).toHaveLength(0)
  })
})
