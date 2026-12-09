import { describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/aztec.js/tx"
import {
  RelayExitNotCheckpointedError,
  RelayExitTippedError,
  WithdrawFinalizationError,
  type RelayExitRequest,
} from "@obsidion/sdk"
import {
  createWithdrawals,
  memoryBackend,
  openDatabase,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { Hex } from "viem"
import {
  awaitsRelayExit,
  pendingRelayExitOf,
  relaysExits,
  requestRelayExits,
} from "../../../src/flows/withdraw/relayExit"

const BURN = `0x${"ab".repeat(32)}` as Hex
const REQUEST_TX = `0x${"cd".repeat(32)}` as Hex
const REQUEST_ID = `0x${"ef".repeat(32)}` as Hex
const ADAPTER = "0x00000000000000000000000000000000000000ad"
const PORTAL = "0x0000000000000000000000000000000000000011"
const EXECUTOR = "0x0000000000000000000000000000000000000044"
const FINALIZATION = "0x1234" as Hex
const INTERACTIONS = [{ call: "relay" }] as never

const relayed = (over: Partial<WithdrawalRecord> = {}) => ({
  localId: "w1",
  networkId: "0xnet",
  recipient: "0x0000000000000000000000000000000000000001" as const,
  recipientProvenance: "saved-recipient" as const,
  amount: "1",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "l2_mined" as const,
  startTime: 1_000,
  l2TxHash: BURN,
  finalizationRequest: FINALIZATION,
  deployment: { portal: PORTAL, l2Token: "0x0a", executor: EXECUTOR },
  relayExit: { adapter: ADAPTER },
  ...over,
})

const built: RelayExitRequest = {
  interactions: INTERACTIONS,
  requests: [{ id: REQUEST_ID, quote: { deadline: 777n } }] as never,
  withdrawalId: "0x01",
}

/** A store of `records` and a pass over it whose chain reads and sends the test sets. */
async function harness(
  records: ReturnType<typeof relayed>[],
  statuses: Record<string, TxStatus> = { [BURN]: TxStatus.CHECKPOINTED },
) {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => 5_000 })
  await store.ready
  for (const record of records) await store.create(record as never)
  const build = vi.fn(async (_: WithdrawalRecord) => built)
  /** What the record held when the node took the request's tx. */
  let atSend: WithdrawalRecord | undefined
  const send = vi.fn(async (_: unknown, onTxHash: (txHash: string) => Promise<void>) => {
    await onTxHash(REQUEST_TX)
    atSend = await store.get("w1")
  })
  const pass = () =>
    requestRelayExits({
      store,
      status: async (txHash) => statuses[txHash] ?? TxStatus.PENDING,
      build,
      send,
    })
  return { store, build, send, pass, sentWith: () => atSend }
}

describe("awaitsRelayExit", () => {
  it.each<[string, Partial<WithdrawalRecord>, boolean]>([
    ["a mined relayed burn", {}, true],
    ["a proven relayed burn", { phase: "finalizing_l1" }, true],
    ["a burn that broadcast its request", { relayExit: undefined }, false],
    [
      "a burn whose request is sent",
      { relayExit: { adapter: ADAPTER, requestTxHash: REQUEST_TX } },
      false,
    ],
    [
      "a burn no request can release",
      { relayExit: { adapter: ADAPTER, unavailable: "tipped" } },
      false,
    ],
    ["a burn that is not sent", { phase: "submitting", l2TxHash: undefined }, false],
    ["a released burn", { phase: "done" }, false],
  ])("%s: %s", (_, over, awaits) => {
    expect(awaitsRelayExit(relayed(over) as WithdrawalRecord)).toBe(awaits)
  })
})

describe("relaysExits", () => {
  const relay = { ledger: "0x1", sponsor: "0x2", vault: "0x3", executor: "0x4" }

  it("relays only on a deployment with an exit adapter, in a session that requests releases", () => {
    const tuple = { relay: { ...relay, exitAdapter: ADAPTER } }
    expect(relaysExits(tuple, { relayExits: true })).toBe(ADAPTER)
    expect(relaysExits(tuple, {})).toBeUndefined()
    expect(relaysExits({ relay }, { relayExits: true })).toBeUndefined()
    expect(relaysExits({}, { relayExits: true })).toBeUndefined()
  })
})

describe("requestRelayExits", () => {
  it("requests a checkpointed burn's release from its saved record, and saves the request before it is sent", async () => {
    const { store, build, send, pass, sentWith } = await harness([relayed()])

    await pass()

    expect(pendingRelayExitOf(build.mock.calls[0]![0])).toEqual({
      adapter: ADAPTER,
      portal: PORTAL,
      executor: EXECUTOR,
      burnTxHash: BURN,
      finalizationRequest: FINALIZATION,
    })
    expect(send.mock.calls[0]![0]).toBe(INTERACTIONS)
    const saved = {
      adapter: ADAPTER,
      requestTxHash: REQUEST_TX,
      requestId: REQUEST_ID,
      deadline: "777",
    }
    expect(sentWith()?.relayExit).toEqual(saved)
    expect(await store.get("w1")).toMatchObject({ phase: "l2_mined", relayExit: saved })
  })

  it("sends one request per burn, however many passes run", async () => {
    const { send, pass } = await harness([relayed()])

    await pass()
    await pass()

    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([TxStatus.PENDING, TxStatus.PROPOSED])("waits while the burn is %s", async (status) => {
    const { build, send, pass } = await harness([relayed()], { [BURN]: status })

    await pass()

    expect(build).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ["the node has no checkpoint data yet", new RelayExitNotCheckpointedError(BURN)],
    ["someone released the burn already", new WithdrawFinalizationError("already-finalized", "")],
  ])("sends nothing and keeps the burn for a later pass when %s", async (_, error) => {
    const { store, build, send, pass } = await harness([relayed()])
    build.mockRejectedValue(error)

    await pass()

    expect(send).not.toHaveBeenCalled()
    expect((await store.get("w1"))?.relayExit).toEqual({ adapter: ADAPTER })
  })

  it("stops asking for a burn no relay request can release", async () => {
    const { store, build, pass } = await harness([relayed()])
    build.mockRejectedValue(new RelayExitTippedError(BURN, 1n))

    await pass()
    await pass()

    expect(build).toHaveBeenCalledTimes(1)
    expect((await store.get("w1"))?.relayExit).toEqual({ adapter: ADAPTER, unavailable: "tipped" })
  })

  it("fails the pass on an enclave that cannot be reached, after it tried every burn", async () => {
    const second = relayed({ localId: "w2", l2TxHash: `0x${"12".repeat(32)}` })
    const { build, pass } = await harness([relayed(), second], {
      [BURN]: TxStatus.CHECKPOINTED,
      [second.l2TxHash]: TxStatus.PROVEN,
    })
    build.mockRejectedValue(new WithdrawFinalizationError("enclave-unavailable", ""))

    await expect(pass()).rejects.toMatchObject({ reason: "enclave-unavailable" })
    expect(build).toHaveBeenCalledTimes(2)
  })

  it("sends again after the node dropped the request's tx", async () => {
    const dropped = `0x${"99".repeat(32)}` as Hex
    const sent = relayed({ relayExit: { adapter: ADAPTER, requestTxHash: dropped } })
    const { send, pass, store } = await harness([sent], {
      [BURN]: TxStatus.PROVEN,
      [dropped]: TxStatus.DROPPED,
    })

    await pass()

    expect(send).toHaveBeenCalledTimes(1)
    expect((await store.get("w1"))?.relayExit?.requestTxHash).toBe(REQUEST_TX)
  })

  it("keeps a tracker write made while the request was built", async () => {
    const { store, build, pass } = await harness([relayed()])
    build.mockImplementation(async () => {
      await store.apply("w1", { type: "patch", fields: { phase: "awaiting_proven" } })
      return built
    })

    await pass()

    expect(await store.get("w1")).toMatchObject({
      phase: "awaiting_proven",
      relayExit: { requestTxHash: REQUEST_TX },
    })
  })
})
