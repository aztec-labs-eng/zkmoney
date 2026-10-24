// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/front-core", async () => ({ runMetadataMigration }))

const chain = vi.hoisted(() => ({
  state: "0xsigned-over" as string,
  uses: 0,
  order: [] as string[],
  prepareRecordUpdate: vi.fn(),
  bootstrap: vi.fn(async (_o: { recordUpdate: { operation: unknown } }) => ({
    payload: {} as { refund?: unknown },
    sendOptions: {},
  })),
}))
const RECORD = { id: "record" }
vi.mock("../../sdk/dist/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../sdk/dist/services/metadataMigration.js")>()),
  readMetadataDestinationState: async () => chain.state,
  prepareRecordUpdate: chain.prepareRecordUpdate,
  checkRecordUpdate: async (_c: unknown, _d: unknown, signed: object) => ({
    ...signed,
    operation: RECORD,
  }),
  serializeRecordUpdate: (signed: object) => JSON.stringify(signed),
  restoreRecordUpdate: async (raw: string) => JSON.parse(raw),
}))
// By path: the sdk build imports oxide's module, which this package does not resolve by name.
vi.mock("../../../vendor/oxide/yarn-project/oxide-client/dest/record_update.js", () => ({
  readRecordUpdateResult: async () =>
    chain.state === "0xcurrent"
      ? { status: "succeeded", txHash: "0x", notification: {}, recordHeld: true }
      : { status: "not-run", nonceUsed: false },
}))
vi.mock("../../sdk/dist/services/migrationBootstrap.js", () => ({
  prepareMigrationBootstrap: chain.bootstrap,
  claimFpcIdentitySubscribed: async () => false,
}))
vi.mock("../../sdk/dist/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => chain.uses,
  hasClaimFpcSubscription: async () => false,
}))
vi.mock("@oxide/l1-contracts", async (original) => ({
  ...(await original<typeof import("@oxide/l1-contracts")>()),
  encodeUserRecordMetadata: () => "0xrecord",
  userRecordStateHash: () => "0xcurrent",
}))

import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../sdk/dist/services/MetadataMigrationService.js"

const OWNER = "0x00000000000000000000000000000000000000a1"
const REGISTRY = "0x00000000000000000000000000000000000000a2"
const NAME_PORTAL = "0x00000000000000000000000000000000000000a3"
const FPC = "0x00000000000000000000000000000000000000a4"

function fixture(options: Record<string, unknown>) {
  const fpc = { equals: () => true, toString: () => FPC }
  const resolve = vi.fn(async () => ({
    recipientHash: { toString: () => "0xrecipient" },
    recoveryCommitment: { toString: () => "0xrecovery" },
    messageSecret: { toString: () => "0xsecret" },
  }))
  const service = new MetadataMigrationService({
    source: options.source as MetadataMigrationSource,
    owner: OWNER,
    record: { rollupVersion: 7n },
    destination: {
      token: "0x00000000000000000000000000000000000000b0",
      rollupVersion: 7n,
      metadataRegistry: REGISTRY,
      namePortal: NAME_PORTAL,
    },
    bootstrap: { fpcAddress: fpc, user: fpc, railId: 0 },
    registered: { fpcAddress: fpc, user: fpc, railId: 1 },
    selfResolver: { resolve },
    wallet: { node: { getNodeInfo: async () => ({ rollupVersion: 7 }) } },
    client: { getBlockNumber: async () => 100n },
    nameClaim: async () => ({ kind: "nameClaim" }),
    recordPasskey: { qx: "0x01", qy: "0x02" },
    signRecordUpdate: async () => ({}),
    ...options,
  } as never)
  return { service }
}

beforeEach(() => {
  chain.state = "0xsigned-over"
  chain.uses = 0
  chain.order = []
  chain.prepareRecordUpdate.mockReset()
  chain.prepareRecordUpdate.mockImplementation(
    async (args: { sign(hash: string, state: string): unknown }) => {
      chain.order.push("consent")
      await args.sign("0xhash", chain.state)
      return { update: {}, expectedStateHash: chain.state, assertion: {}, operation: RECORD }
    },
  )
})

vi.mock("../../front-core/dist/core/migration/runMetadataMigration", async (original) => {
  const real = await original<
    typeof import("../../front-core/dist/core/migration/runMetadataMigration")
  >()
  return {
    runMetadataMigration: (controller: any, options: any) =>
      real.runMetadataMigration(controller, { ...options, pollMs: 0 }),
  }
})
vi.mock("../../sdk/dist/services/migrationDeposit.js", () => ({
  migrationSipaCoordinates: () => ({ day: 1, nonce: ++nonce }),
  resolveMigrationDeposit: async (_c: unknown, day: number, n: number) => ({
    sipaAddress: `0x${String(day * 1000 + n).padStart(40, "0")}`,
    resolution: {
      messageSecret: {},
      recipientHash: `0x${String(day * 1000 + n).padStart(64, "0")}`,
    },
  }),
  migrationNotificationCalls: async () => [],
}))
vi.mock("../../sdk/dist/feePaymentMethod/claimSponsoredCall.js", () => ({
  buildClaimSponsorPayload: async (o: { innerCalls: unknown[] }) => ({ refund: o.innerCalls[0] }),
}))
vi.mock("../../sdk/dist/feePaymentMethod/claimFpcBatchGas.js", () => ({
  claimFpcSponsoredFee: () => ({}),
}))
import { FrozenMetadataMigrationSource } from "../../sdk/dist/services/FrozenMetadataMigrationSource.js"
import { MetadataMigrationController } from "../../front-core/dist/core/migration/MetadataMigrationController"
import { runMetadataMigration } from "../../front-core/dist/core/migration/runMetadataMigration"
import { runMigrationQueue } from "../src/features/migration/runMigrationQueue"
import { frozenRuntimeFromSourceGeneration } from "../../sdk/dist/services/sourceGenerationRuntime.js"
import {
  ApprovalGate,
  savedChallengeSigner,
} from "../../front-core/dist/core/migration/savedApprovals"
let nonce = 0
const DAI = "0x00000000000000000000000000000000000000b0"
const SUSDS = "0x00000000000000000000000000000000000000b1"

function mixedFixture(route: "other-token" | "same-token") {
  nonce = 0
  const durable = new Map<string, string>()
  const storage = {
    getItem: async (k: string) => durable.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      durable.set(k, v)
    },
  }
  const spent = new Set<string>()
  const sent: string[] = []
  const approvals: string[] = []
  const operations = new Map<string, unknown>()
  const broadcaster = {
    methods: new Proxy(
      {},
      {
        get: () => (target: { toString(): string }) => ({
          request: async () => ({ calls: [operations.get(target.toString())] }),
        }),
      },
    ),
  }
  const caches = new Map<string, Map<string, unknown>>()
  const fpc = { equals: () => true, toString: () => FPC }
  chain.bootstrap.mockImplementation(async (o: { recordUpdate: { operation: unknown } }) => ({
    payload: { refund: o.recordUpdate.operation },
    sendOptions: {},
  }))
  const apply = (operation: any) => {
    const id = operation.id ?? operation.calldata.toString()
    spent.add(id)
    sent.push(id)
  }
  const wallet = {
    node: {
      getNodeInfo: async () => ({ rollupVersion: 7 }),
      getTxReceipt: async () => ({ status: "mined", executionResult: "success" }),
    },
    sendTx: async (payload: any, options: any) => {
      await options.onTxHash(`0x${String(sent.length + 1).padStart(64, "0")}`)
      apply(payload.refund)
      chain.state = "0xcurrent"
      chain.uses = 1
    },
  }
  const client = { getBlockNumber: async () => 100n, call: async () => ({}) }
  const destination = {
    token: DAI,
    portal: OWNER,
    factory: OWNER,
    rollupVersion: 7n,
    chainId: 31337n,
    metadataRegistry: REGISTRY,
    namePortal: NAME_PORTAL,
  }
  const make = (id: string, recoveryOnly = false) => {
    const gate = new ApprovalGate()
    const asset = id === "savings" && route === "other-token" ? SUSDS : DAI
    // Each source's refunds pay through its own subsidy, which keys the broadcast it sends.
    const subsidy =
      id === "dai"
        ? "0x00000000000000000000000000000000000000c1"
        : "0x00000000000000000000000000000000000000c2"
    let saved = caches.get(id)
    if (!saved) caches.set(id, (saved = new Map()))
    // The bundle signs each refund's challenge through the session's saved, gated signer.
    const signRefund = savedChallengeSigner(
      async (_challenge: Uint8Array) => {
        approvals.push(id)
        return { approved: id }
      },
      storage,
      `${id}/approvals`,
      undefined,
      gate,
    )
    const runtime = {
      identity: id,
      candidates: async () => ({
        candidates: spent.has(id) ? [] : [{ id, kind: "note", amount: "100" }],
        maxNotesPerBatch: 2,
        maxBatchAmount: 1000n,
      }),
      validate: async () => {},
      refunded: async () => spent.has(id),
      build: async () => {
        await signRefund(Buffer.from(id))
        return { amount: 100n, operation: { id } }
      },
    }
    const sourceRuntime = frozenRuntimeFromSourceGeneration({
      identity: runtime.identity,
      validate: runtime.validate,
      refunded: runtime.refunded,
      candidates: async () => {
        const read = await runtime.candidates()
        return { ...read, maxBatchAmount: String(read.maxBatchAmount) }
      },
      build: async () => {
        const built = await runtime.build()
        operations.set(subsidy, built.operation)
        return {
          amount: String(built.amount),
          operation: {
            target: "0x00000000000000000000000000000000000000a5",
            payoutToken: asset,
            calldata: `0x${Buffer.from(id).toString("hex")}`,
          },
        }
      },
    } as never)
    const source = new FrozenMetadataMigrationSource({
      runtime: sourceRuntime,
      migration: {
        executor: "0x00000000000000000000000000000000000000c0",
        subsidy,
        payoutToken: asset,
      },
      broadcaster,
      destinationAsset: asset,
      destination: { ...destination, token: asset },
      owner: OWNER,
      registered: { user: fpc, policy: {} },
      client,
      wallet,
      batches: {
        get: async (k: string) => saved!.get(k),
        set: async (k: string, v: unknown) => {
          saved!.set(k, structuredClone(v))
        },
      },
      received: async () => true,
    } as never)
    const service = fixture({
      source,
      recoveryOnly,
      wallet,
      client,
      destination,
      ...(asset === SUSDS ? { depositDestination: { ...destination, token: SUSDS } } : {}),
      received: async () => true,
    }).service
    vi.spyOn(service as any, "attestation").mockResolvedValue({ message: undefined })
    const controller = new MetadataMigrationController(
      storage,
      service as never,
      id,
      undefined,
      gate,
    )
    return { source, service, controller, saved }
  }
  return { make, spent, sent, approvals, durable }
}

// The real queue, runner, controller, service and frozen planner execute together.
// RPC responses, proof construction and chain inclusion are simulated. This is not an E2E sandbox.
describe.each(["other-token", "same-token"] as const)("mixed sources via %s", (route) => {
  it("sends both sources when metadata and sponsorship are already current", async () => {
    chain.state = "0xcurrent"
    chain.uses = 1
    const f = mixedFixture(route)
    const jobs = [f.make("dai"), f.make("savings", true)]
    const result = await runMigrationQueue(jobs, {
      signal: AbortSignal.timeout(1500),
      onActive: () => () => {},
      onPrepared: () => {},
      onArriving: () => {},
    })
    console.log(
      JSON.stringify({ route, alreadyCurrent: true, result, sent: f.sent, approvals: f.approvals }),
    )
    expect(result).toBe(true)
    expect(f.sent).toEqual(["dai", "savings"])
    expect(f.approvals).toEqual(["dai", "savings"])
  })
  it("sends both sources' refunds after the first source's record update", async () => {
    const f = mixedFixture(route)
    const jobs = [f.make("dai"), f.make("savings", true)]
    const records: any[] = []
    const result = await runMigrationQueue(jobs, {
      signal: AbortSignal.timeout(1500),
      onActive: () => () => {},
      onPrepared: () => {},
      onArriving: () => {},
      onRecord: (job, record) => records.push({ id: jobs.indexOf(job), record }),
    })
    console.log(
      JSON.stringify({
        route,
        restart: false,
        result,
        sent: f.sent,
        approvals: f.approvals,
        records,
      }),
    )
    expect(result).toBe(true)
    expect(f.sent).toEqual(["record", "dai", "savings"])
    expect(f.approvals).toEqual(["dai", "savings"])
  })
  it.skipIf(route !== "same-token")(
    "also preserves both sources when Savings is first in manifest order",
    async () => {
      const f = mixedFixture(route)
      const jobs = [f.make("savings"), f.make("dai", true)]
      const result = await runMigrationQueue(jobs, {
        signal: AbortSignal.timeout(1500),
        onActive: () => () => {},
        onPrepared: () => {},
        onArriving: () => {},
      })
      console.log(
        JSON.stringify({
          route,
          reverse: true,
          result,
          sent: f.sent,
          approvals: f.approvals,
          second: jobs[1]!.controller.getSnapshot(),
        }),
      )
      expect(result).toBe(true)
      expect(f.sent).toEqual(["record", "savings", "dai"])
    },
  )
  it.each([
    ["sends it from its saved approval, asking none again", true],
    ["waits for an approval it never saved, under the real approval gate", false],
  ])("restarts the second source and %s", async (_, kept) => {
    const f = mixedFixture(route)
    const first = f.make("dai"),
      second = f.make("savings", true)
    await first.controller.advance(true, undefined, { prepareOnly: true })
    await second.controller.advance(true, undefined, { prepareOnly: true })
    await runMetadataMigration(first.controller, {
      signal: AbortSignal.timeout(1500),
      prompts: false,
      pollMs: 0,
      untilArriving: true,
    })
    if (!kept)
      for (const k of f.durable.keys()) if (k.startsWith("savings/approvals/")) f.durable.delete(k)
    const approvalsBefore = [...f.approvals]
    const restarted = f.make("savings")
    await restarted.controller.load()
    const result = await runMetadataMigration(restarted.controller, {
      signal: AbortSignal.timeout(1500),
      prompts: false,
      pollMs: 0,
      untilArriving: true,
    })
    console.log(
      JSON.stringify({ route, restart: true, kept, result, sent: f.sent, approvals: f.approvals }),
    )
    expect(result?.phase).toBe(kept ? "done" : "needsApproval")
    expect(result?.stale).toBeUndefined()
    expect(f.sent).toEqual(kept ? ["record", "dai", "savings"] : ["record", "dai"])
    expect(f.approvals).toEqual(approvalsBefore)
  })
})
