import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxExecutionResult, TxStatus } from "@aztec/stdlib/tx"
import { privateKeyToAccount } from "viem/accounts"
import { zeroHash, type Address, type Hex } from "viem"
import {
  decodeMetadataUpdateIntentData,
  decodeUserRecordMetadata,
  userRecordStateHash,
} from "@oxide/l1-contracts"
import {
  MetadataMigrationService,
  type MetadataMigrationServiceOptions,
} from "../../src/services/MetadataMigrationService.js"
import {
  FrozenMetadataMigrationSource,
  type FrozenMigrationRuntime,
} from "../../src/services/FrozenMetadataMigrationSource.js"
import { SipaSelfResolver } from "../../src/services/sipaSelfResolve.js"
import { MetadataMigrationController } from "../../../front-core/src/core/migration/MetadataMigrationController.js"
import type { MigrationFundingBatch } from "@obsidion/core/types"

// Real wallet codecs, bootstrap assembly, source adapter and durable driver. Contract responses
// and source proofs are synthetic. This does not implement or claim compatibility with Aztec v6.
const chain = vi.hoisted(() => ({
  recurring: false,
  messages: false,
  attestation: false,
  sweeps: new Map<string, unknown[]>(),
  subscribe: vi.fn(async (args) => ({ calls: args.innerCalls, gate: args.gate })),
  sponsor: vi.fn(async (args) => ({ calls: args.innerCalls })),
}))
vi.mock("../../src/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSubscribePayload: chain.subscribe,
  buildClaimSponsorPayload: chain.sponsor,
}))
vi.mock("../../src/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))
vi.mock("../../src/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => (chain.recurring ? 10 : 0),
  hasClaimFpcSubscription: async () => chain.recurring,
}))
vi.mock("@aztec/aztec.js/messaging", () => ({ isL1ToL2MessageReady: async () => chain.messages }))
vi.mock("../../src/services/registrationMessage.js", () => ({
  REGISTRATION_MESSAGE_SECRET: 1,
  registrationInbox: () => ({}),
  findRegistrationMessage: async () =>
    chain.attestation ? { status: "consumable", leafIndex: 3n } : undefined,
}))
vi.mock("../../src/services/sipaClaim.js", async (original) => ({
  ...(await original<typeof import("../../src/services/sipaClaim.js")>()),
  readSweepEvents: async (_client: unknown, address: string) => chain.sweeps.get(address) ?? [],
  readDepositMessageKey: async () => Fr.ONE,
}))
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address
const field = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
const token = addr(50),
  metadataSipa = addr(60),
  depositSipa = addr(61),
  sourcePool = addr(70)

function fixture() {
  const destination = {
    chainId: 31337n,
    rollupVersion: 60001n,
    nameRegistry: addr(1),
    metadataRegistry: addr(2),
    controller: addr(3),
    factory: addr(4),
    pool: addr(5),
    implementation: addr(6),
    namePortal: addr(7),
  }
  const user = AztecAddress.fromStringUnsafe(field(12)),
    fpcAddress = AztecAddress.fromStringUnsafe(field(14))
  const resolver = new SipaSelfResolver(
    123n,
    new SipaSelfResolver(456n, { x: 1n, y: 2n }).userPublicKey,
  )
  const resolve = resolver.resolve.bind(resolver)
  vi.spyOn(resolver, "resolve").mockImplementation((user, day, nonce) =>
    resolve(user, day, nonce ?? 7),
  )
  const record = {
    l2Address: field(12),
    rollupVersion: 60001n,
    publicKey: resolver.userPublicKey,
    resolverOperator: addr(13),
  }
  const state = {
    hash: zeroHash as Hex,
    registry: destination.metadataRegistry,
    bootstrapSpent: false,
    included: false,
  }
  const readContract = vi.fn(
    async ({
      address,
      functionName,
      args,
    }: {
      address: Address
      functionName: string
      args?: any[]
    }) => {
      switch (functionName) {
        case "accountMetadataRegistry":
          return state.registry
        case "registrationController":
          return destination.controller
        case "implementationFor":
          return args?.[1] === 3 ? destination.implementation : addr(8)
        case "nameOf":
          return field(9)
        case "metadataStateHash":
          return state.hash
        case "predictSIPA":
          return args?.[0] === destination.implementation ? metadataSipa : depositSipa
        case "depositFee":
          return address === destination.implementation ? 5n : 2n
        case "isValidSignature":
          return "0x1626ba7e"
        default:
          throw new Error(`Unexpected destination read ${functionName}`)
      }
    },
  )
  const client = {
    getChainId: async () => 31337,
    getBlockNumber: async () => 1n,
    readContract,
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
      await options.beforeSubmit(field(80 + sends.length))
      sends.push(payload)
      return { txHash: field(79 + sends.length) }
    }),
  }
  const broadcaster = {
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
  const runtime: FrozenMigrationRuntime = {
    identity: JSON.stringify({
      rollup: addr(92),
      rollupVersion: 50001,
      pool: sourcePool,
      generation: "source-test-runtime",
    }),
    validate: vi.fn(async () => {}),
    candidates: vi.fn(async () => ({
      maxBatchSize: 1,
      notes: [
        { id: "first", amount: "30" },
        { id: "last", amount: "20" },
      ].filter((n) => !spent.has(n.id)),
    })),
    build: vi.fn(async (selection, _recipient, _tip) => ({
      amount: selection[0] === "first" ? 30n : 20n,
      operation: {
        target: sourcePool,
        payoutToken: token,
        calldata: field(selection[0] === "first" ? 100 : 101),
      },
    })),
    refunded: vi.fn(async (selection) => selection.every((id) => spent.has(id))),
  }
  const batches = new Map<string, MigrationFundingBatch>()
  const tokenService = { ensureSweptDeposit: vi.fn(async () => {}) }
  const registered = { user, fpcAddress, railId: 2, policy: {}, fpcArtifact: {} }
  const makeSource = () =>
    new FrozenMetadataMigrationSource({
      runtime,
      destinationAsset: token,
      client,
      wallet,
      destination: {
        portal: addr(10),
        pool: destination.pool,
        factory: destination.factory,
        rollupVersion: destination.rollupVersion,
        tokenService,
      },
      selfResolver: resolver,
      broadcaster,
      registered,
      quoteProcessorTip: async () => 1n,
      batches: {
        get: async (id: string) => structuredClone(batches.get(id)),
        set: async (id: string, batch: MigrationFundingBatch) => {
          batches.set(id, structuredClone(batch))
        },
      },
    } as unknown as ConstructorParameters<typeof FrozenMetadataMigrationSource>[0])
  const signConsent = vi.fn((hash: Hex) => privateKeyToAccount(field(123)).sign({ hash }))
  const options = {
    client,
    wallet,
    destination,
    portal: addr(10),
    owner: addr(11),
    record,
    selfResolver: resolver,
    broadcaster,
    tokenService,
    bootstrap: { ...registered, railId: 1 },
    registered,
    nameClaim: async () => ({ kind: "nameClaim" }),
    bindingWitness: async () => ({}),
    signConsent,
    accountSetup: async () => ({}),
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
    sends,
    tokenService,
    signConsent,
    readContract,
    wallet,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  chain.recurring = chain.messages = chain.attestation = false
  chain.sweeps.clear()
})

describe("inter-rollup wallet behavior against a synthetic future destination", () => {
  it("restarts through frozen refunds, new metadata, subscription and an ordinary remaining deposit", async () => {
    const f = fixture()
    let { controller } = f
    await controller.advance(true)
    expect(controller.getSnapshot()?.error).toBeUndefined()
    expect(f.sends).toHaveLength(1)
    const intent = decodeMetadataUpdateIntentData(
      JSON.parse(controller.getSnapshot()!.plan!).intentData,
    )
    expect(intent).toMatchObject({
      owner: addr(11),
      metadataRegistry: addr(2),
      rollupVersion: 60001n,
      namePortal: addr(7),
      namePortalRecipient: field(14),
      expectedStateHash: zeroHash,
    })
    expect(decodeUserRecordMetadata(intent.metadata)).toEqual(f.options.record)
    expect(f.runtime.build).toHaveBeenCalledWith(["first"], metadataSipa, 1n)
    expect(f.sends[0].calls.map((call: any) => call.name)).toEqual([
      expect.stringContaining("broadcast_l1_operation"),
      expect.stringContaining("broadcast_sipa"),
    ])
    expect(f.sends[0].gate.kind).toBe("nameClaim")
    expect(f.sends[0].calls[0].args[0].toString()).toBe(sourcePool)
    expect(f.sends[0].calls[1].args[4].toString()).toBe(addr(6))
    expect(f.sends[0].calls[1].args[6].toString()).toBe(addr(5))
    expect(f.sends[0].calls[1].args[7]).toBe(false)
    controller = f.make().controller
    await controller.load()
    await controller.advance()
    expect(f.sends).toHaveLength(1)
    expect(f.signConsent).toHaveBeenCalledTimes(1)
    f.state.included = f.state.bootstrapSpent = true
    await controller.advance()
    expect(controller.getSnapshot()?.phase).toBe("awaitingMessages")
    expect(chain.sponsor).not.toHaveBeenCalled()
    f.spent.add("first")
    f.state.hash = userRecordStateHash(f.options.record)
    chain.sweeps.set(metadataSipa, [{ index: 1n, amount: 24n, txHash: field(101) }])
    chain.messages = true
    await controller.advance()
    expect(f.sends).toHaveLength(1) // Deposit alone cannot activate registration.
    chain.attestation = true
    await controller.advance()
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].gate.kind).toBe("registration")
    expect(f.tokenService.ensureSweptDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 24n, recipient: f.options.registered.user }),
    )
    controller = f.make().controller
    await controller.load()
    await controller.advance()
    expect(f.sends).toHaveLength(2)
    chain.recurring = true
    await controller.advance()
    expect(controller.getSnapshot()?.phase).toBe("recovering")
    expect(f.sends).toHaveLength(3)
    expect(f.runtime.build).toHaveBeenCalledWith(["last"], depositSipa, 1n)
    expect(f.sends[2].calls.map((call: any) => call.name)).toEqual([
      expect.stringContaining("broadcast_l1_operation"),
      expect.stringContaining("broadcast_sipa"),
    ])
    expect(chain.sponsor).toHaveBeenCalledTimes(1)
    expect(f.sends[2].calls[0].args[0].toString()).toBe(sourcePool)
    expect(f.sends[2].calls[1].args[4].toString()).toBe(addr(8))
    expect(f.sends[2].calls[1].args[7]).toBe(true)
    expect(f.signConsent).toHaveBeenCalledTimes(1)
    f.spent.add("last")
    controller = f.make().controller
    await controller.load()
    await controller.advance()
    expect(controller.getSnapshot()?.phase).toBe("recovering") // Source spentness is not a receipt.
    expect(f.sends).toHaveLength(3)
    chain.sweeps.set(depositSipa, [{ index: 2n, amount: 17n, txHash: field(102) }])
    await controller.advance()
    await controller.advance()
    expect(controller.getSnapshot()).toMatchObject({ phase: "done", allowance: "registered" })
    expect(f.tokenService.ensureSweptDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 17n }),
    )
    expect(f.batches.get("remaining-0")?.received).toBe(true)
    expect(f.readContract.mock.calls.some(([call]) => call.functionName === "userRecords")).toBe(
      false,
    )
    // The proof runtime has no transaction submission API; all three sends use the destination.
    expect(f.wallet.sendTx).toHaveBeenCalledTimes(3)
  })
  it("rejects a destination node mismatch before consent or source proving", async () => {
    const f = fixture()
    f.wallet.node.getNodeInfo.mockResolvedValue({ rollupVersion: 50001 } as never)
    await expect(f.service.prepare()).rejects.toThrow("different destination rollup")
    expect(f.signConsent).not.toHaveBeenCalled()
    expect(f.runtime.build).not.toHaveBeenCalled()
  })
  it("rejects a changed registry before publishing a prepared batch", async () => {
    const f = fixture()
    const plan = await f.service.prepare()
    f.state.registry = addr(200)
    await expect(f.service.broadcast(plan, vi.fn())).rejects.toThrow(
      "registry or controller changed",
    )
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
