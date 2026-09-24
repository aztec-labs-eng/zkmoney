/**
 * The bell carries a funded registration as one chain-owned operation: the detection tick starts it
 * when the deposit lands, a reload leaves it alone, and the tick ends it with the record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type Hex } from "viem"
import {
  NameClaimStore,
  OperationStore,
  PendingRegistrationStore,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"

const { readNameClaimLog, fireEvent } = vi.hoisted(() => ({
  readNameClaimLog: vi.fn(),
  fireEvent: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readNameClaimLog,
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent }))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111 }),
}))

import {
  getPendingStore,
  runBootDetection,
  runDetectionTick,
  type WebDetectionDeps,
} from "../src/features/onboarding/webRegistration"
import {
  registrationOperationId,
  syncRegistrationOperations,
} from "../src/features/onboarding/registrationOperation"
import { getOperationStore, tabBoundOperation } from "../src/features/operations/operations"
import { operationEntry } from "../src/features/operations/operationEntries"
import { recoverInterrupted } from "../src/features/operations/OperationsMount"
import type { WebWalletConfig } from "../src/config/env"
import { WebStorageAdapter } from "../src/platform/storage/WebStorageAdapter"

const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER = "0x00000000000000000000000000000000000000bb" as Address
const NAME_HASH = `0x${"77".repeat(32)}` as Hex
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const SIPA = "0x00000000000000000000000000000000000000C3" as Address
const FEE_TOKEN = "0x00000000000000000000000000000000000000d4" as Address
const FUNDING_TX = `0x${"f1".repeat(32)}` as Hex
const OPERATION_ID = registrationOperationId(SIPA)

function resetStores(): PendingRegistrationStore {
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  OperationStore.reset()
  NameClaimStore.resetForTests()
  localStorage.clear()
  NameClaimStore.get(new WebStorageAdapter())
  return getPendingStore()
}

function record(
  over: Partial<PendingRegistrationRecord> = {},
): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: NAME_HASH,
    l2Address: L2_ADDRESS,
    l1ChainId: 11155111,
    sipaAddress: SIPA,
    fee: "1",
    beneficiary: "0x00000000000000000000000000000000000000b5",
    depositToken: FEE_TOKEN,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: Date.now(),
    ...over,
  }
}

/** Registry reads say nothing yet; the deposit reads say what `balance` holds against a floor of 1. */
function detectionDeps(
  store: PendingRegistrationStore,
  over: { balance?: bigint; owner?: Address } = {},
) {
  return {
    env: {
      registry: OTHER,
      factory: OTHER,
      entryPoint: OTHER,
      ensDomain: "oxidestaging.eth",
      resolver: OTHER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    },
    l1: {
      getCode: vi.fn(async () => "0x"),
      predictAccountAddress: vi.fn(async () => ACCOUNT),
      readUserAddress: vi.fn(async () => over.owner ?? zeroAddress),
      readNameOf: vi.fn(async () => `0x${"00".repeat(32)}`),
      readAccountMetadataRegistry: vi.fn(async () => OTHER),
      readUserRecord: vi.fn(async () => ({
        l2Address: L2_ADDRESS,
        rollupVersion: 3n,
        publicKey: { x: 1n, y: 2n },
        resolverOperator: OTHER,
      })),
    },
    deposits: {
      readFunding: vi.fn(async () => [{ txHash: FUNDING_TX }]),
      readBalance: vi.fn(async () => over.balance ?? 0n),
      readSweeps: vi.fn(async () => []),
      floor: vi.fn(async () => 1n),
      scheduleFee: vi.fn(async () => 1n),
    },
    pendingStore: store,
    publicClient: {},
  } as unknown as WebDetectionDeps
}

/** A record the tick sees funded, and the operation that tick starts. */
async function funded() {
  const store = resetStores()
  await store.upsert(ACCOUNT, {}, record())
  expect(await runDetectionTick(detectionDeps(store, { balance: 10n }))).toBe("pending")
  expect(store.get(ACCOUNT)?.phase).toBe("funded")
  // The funded tick asks for room before the next one; here that room has passed.
  await store.upsert(ACCOUNT, { nextAttemptAt: undefined })
  return store
}

beforeEach(() => {
  readNameClaimLog.mockReset().mockResolvedValue(null)
  fireEvent.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("a funded registration in the bell", () => {
  it("starts one chain-owned operation when the deposit lands, and a second tick adds none", async () => {
    const store = await funded()
    const ops = getOperationStore()
    const started = ops.get(OPERATION_ID)
    expect(started).toMatchObject({ flow: "registration", summary: "@alice", state: "sent" })
    expect(started?.txHash).toBeUndefined()
    // Nothing in this tab runs it: closing the tab loses nothing, and the resolver may see it.
    expect(ops.isLive(OPERATION_ID)).toBe(false)
    expect(tabBoundOperation(ops.list())).toBeUndefined()
    expect(ops.unowned().map((r) => r.operationId)).toEqual([OPERATION_ID])

    await runDetectionTick(detectionDeps(store, { balance: 10n }))
    const registrations = ops.list().filter((r) => r.flow === "registration")
    expect(registrations).toHaveLength(1)
    expect(registrations[0].startedAt).toBe(started?.startedAt)
  })

  it("survives a reload: the boot sweep and the chain resolver both leave it", async () => {
    await funded()
    const ops = getOperationStore()
    await recoverInterrupted(Date.now() + 1, Date.now() + 2)
    expect(ops.get(OPERATION_ID)?.state).toBe("sent")

    // The relayer's sweep is an L1 transaction: with no L2 hash to look up the node is never asked.
    const getTxReceipt = vi.fn(async () => ({ status: "dropped" }))
    await ops.resolveSent({ getTxReceipt } as never)
    expect(getTxReceipt).not.toHaveBeenCalled()
    expect(ops.get(OPERATION_ID)?.state).toBe("sent")
  })

  it("settles when the Registry confirms the name, with no row in the notifications list", async () => {
    const store = await funded()
    expect(await runDetectionTick(detectionDeps(store, { owner: ACCOUNT }))).toBe("confirmed")
    const settled = getOperationStore().get(OPERATION_ID)
    expect(settled?.state).toBe("settled")
    expect(settled?.endedAt).toBeDefined()
    // Home's own registration rows report the ending.
    expect(operationEntry(settled!)).toBeNull()
  })

  it("goes when the name is lost: the lost-race notice reports that", async () => {
    const store = await funded()
    expect(await runDetectionTick(detectionDeps(store, { owner: OTHER }))).toBe("taken")
    expect(getOperationStore().get(OPERATION_ID)).toBeNull()
  })

  it("goes when the deposit is recovered before any sweep", async () => {
    const store = await funded()
    await store.upsert(ACCOUNT, {
      fundedAt: undefined,
      fundingTxHash: undefined,
      phase: "awaiting_deposit",
    })
    await runDetectionTick(detectionDeps(store))
    expect(getOperationStore().get(OPERATION_ID)).toBeNull()
  })

  it("never starts for a deposit below the floor", async () => {
    const store = resetStores()
    await store.upsert(ACCOUNT, {}, record())
    await runDetectionTick(detectionDeps(store))
    expect(getOperationStore().list()).toHaveLength(0)
  })

  it("boot detection ends the row of a record another page closed", async () => {
    const store = await funded()
    // Closed elsewhere: this page's operation store still shows the deposit registering.
    await store.close(ACCOUNT, "confirmed")
    expect(getOperationStore().get(OPERATION_ID)?.state).toBe("sent")
    expect(await runBootDetection({} as WebWalletConfig)).toBe("idle")
    expect(getOperationStore().get(OPERATION_ID)?.state).toBe("settled")
  })

  it("drops a running operation whose record is gone, and only in this scope", async () => {
    resetStores()
    const ops = getOperationStore()
    for (const [operationId, scope] of [
      [registrationOperationId(`0x${"01".repeat(20)}`), null],
      [registrationOperationId(`0x${"02".repeat(20)}`), "another-account"],
    ] as const) {
      await ops.begin({ operationId, flow: "registration", summary: "@bob", scope })
      await ops.markSent(operationId, undefined as unknown as string)
      ops.release(operationId)
    }
    await syncRegistrationOperations([])
    expect(ops.list().map((r) => r.scope)).toEqual(["another-account"])
  })
})
