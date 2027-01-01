/**
 * Whether a burn's release is owed a request, and as which attempt. A request that can still run
 * owes nothing, an expired one owes the next attempt, and a burn with no request on record owes its
 * first once one that another device made has expired. A batch's request owes nothing while the batch
 * may still land, and the same attempt once it failed. Nothing is owed before the proof, without the
 * finalization data a request is built from, or once the burn is too old for a relayer to run it.
 */
import { describe, expect, it } from "vitest"
import { RELAY_EXPIRY_MARGIN_MS } from "@obsidion/sdk"
import { UNRECORDED_REQUEST_WAIT_MS } from "../../../src/engine/deposits/broadcastRelays"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { RELAYER_MAX_PENDING_AGE_MS } from "../../../src/engine/moves/moveState"
import { operationIndex } from "../../../src/engine/operations/operations"
import type {
  OperationRecord,
  OperationState,
} from "../../../src/engine/operations/operationTransition"
import {
  releaseFacts,
  releaseOwed,
  type ReleaseFacts,
} from "../../../src/engine/withdrawals/releaseRequests"
import { BURNED_AT, MINUTE, PROVEN_AT, provenBurn, requestId } from "./releaseFixtures"

/** A request's deadline, in seconds: two hours after the proof. */
const DEADLINE = (PROVEN_AT + 120 * MINUTE) / 1000
const EXPIRED_AT = DEADLINE * 1000 + RELAY_EXPIRY_MARGIN_MS
/** When a burn is too old for a relayer to run. */
const TOO_OLD_AT = BURNED_AT + RELAYER_MAX_PENDING_AGE_MS

const proven = (over: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  burnedAtMs: BURNED_AT,
  provenAtMs: PROVEN_AT,
  hasFinalizationData: true,
  ...over,
})
const requested = (attempt = 0, batch?: OperationState) =>
  proven({ relay: { deadline: DEADLINE, attempt, batch } })
const NO_OPERATIONS = operationIndex([])

describe("releaseOwed", () => {
  it.each<[string, ReleaseFacts, number, { attempt: number } | undefined]>([
    ["nothing while the burn's own request can still run", requested(), EXPIRED_AT, undefined],
    ["nothing while a later request can still run", requested(1), EXPIRED_AT, undefined],
    ["the next attempt once the burn's own expired", requested(), EXPIRED_AT + 1, { attempt: 1 }],
    ["the attempt after an expired retry", requested(2), EXPIRED_AT + 1, { attempt: 3 }],
    [
      "nothing while the request's batch is proven, expired or not",
      requested(1, "local"),
      EXPIRED_AT + 1,
      undefined,
    ],
    [
      "nothing while the request's batch may still land, expired or not",
      requested(1, "sent"),
      EXPIRED_AT + 1,
      undefined,
    ],
    [
      "the same attempt once the request's batch failed, expired or not",
      requested(1, "failed"),
      EXPIRED_AT,
      { attempt: 1 },
    ],
    [
      "nothing while the request of a settled batch can still run",
      requested(1, "settled"),
      EXPIRED_AT,
      undefined,
    ],
    [
      "the next attempt once the request of a settled batch expired",
      requested(1, "settled"),
      EXPIRED_AT + 1,
      { attempt: 2 },
    ],
    [
      "nothing for a failed batch's request of a burn too old to run",
      requested(1, "failed"),
      TOO_OLD_AT,
      undefined,
    ],
    [
      "nothing for a burn with no request on record while another device's can run",
      proven(),
      PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS - 1,
      undefined,
    ],
    [
      "the first attempt for that burn once it can not",
      proven(),
      PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS,
      { attempt: 0 },
    ],
    [
      "nothing before the burn is proven",
      proven({ provenAtMs: undefined }),
      PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS,
      undefined,
    ],
    [
      "nothing without the finalization data, whatever the request",
      { ...requested(), hasFinalizationData: false },
      EXPIRED_AT + 1,
      undefined,
    ],
    [
      "nothing without the finalization data of an unrequested burn",
      proven({ hasFinalizationData: false }),
      PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS,
      undefined,
    ],
    [
      "the next attempt just before the burn is too old",
      requested(1),
      TOO_OLD_AT - 1,
      { attempt: 2 },
    ],
    ["nothing for an expired request of a burn that old", requested(1), TOO_OLD_AT, undefined],
    ["nothing for an unrequested burn that old", proven(), TOO_OLD_AT, undefined],
  ])("owes %s", (_, burn, now, owed) => {
    expect(releaseOwed(burn, now, now)).toEqual(owed)
  })

  it("judges a request at L1's time, and the wait of a burn with none at the device's", () => {
    const wait = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS
    expect(releaseOwed(requested(), EXPIRED_AT + 1, EXPIRED_AT)).toBeUndefined()
    expect(releaseOwed(proven(), wait, PROVEN_AT)).toEqual({ attempt: 0 })
  })
})

describe("releaseFacts", () => {
  it("reads a proven burn's request, its times and its finalization data off its record", () => {
    const relay = { requestId: requestId(1), deadline: DEADLINE, attempt: 2 }
    expect(releaseFacts(provenBurn(1, { relay }), NO_OPERATIONS)).toEqual({
      relay,
      burnedAtMs: BURNED_AT + 1,
      provenAtMs: PROVEN_AT,
      hasFinalizationData: true,
    })
  })

  it("reads where a request's batch stands off its Operation, and as landed once that is gone", () => {
    const operations = operationIndex([
      { operationId: "batch1", state: "failed", flow: "withdraw", summary: "", startedAt: 1 },
    ] as OperationRecord[])
    const batchOf = (operationId: string) => {
      const relay = { requestId: requestId(1), deadline: DEADLINE, attempt: 1, operationId }
      return releaseFacts(provenBurn(1, { relay }), operations).relay?.batch
    }
    expect(batchOf("batch1")).toBe("failed")
    expect(batchOf("batch2")).toBeUndefined()
  })

  it.each([
    ["a burn still waiting for its proof", { phase: "awaiting_proven" }],
    ["a mined burn", { phase: "l2_mined" }],
    ["a released burn", { phase: "done" }],
  ] as const)("counts %s as unproven", (_, over) => {
    expect(releaseFacts(provenBurn(1, over), NO_OPERATIONS).provenAtMs).toBeUndefined()
  })

  it("dates a burn with no mined time, and a proof no build timed, by the burn's start", () => {
    const dated = (over: Partial<WithdrawalRecord>) =>
      releaseFacts(provenBurn(1, over), NO_OPERATIONS)
    expect(dated({ minedAt: undefined }).burnedAtMs).toBe(BURNED_AT + 1)
    expect(dated({ phaseEnteredAt: undefined }).provenAtMs).toBe(BURNED_AT + 1)
  })

  it("counts a rebuilt burn's proof from when this device saw it, and its data as readable", () => {
    // The record keeps no request, and the burn's own may still run: the wait starts here.
    const rebuilt = provenBurn(1, { rebuilt: true, finalizationRequest: undefined })
    expect(releaseFacts(rebuilt, NO_OPERATIONS)).toEqual({
      relay: undefined,
      burnedAtMs: BURNED_AT + 1,
      provenAtMs: PROVEN_AT,
      hasFinalizationData: true,
    })
  })

  it.each([
    ["the account's own burn, from its recovery events", {}, true],
    ["no link's burn, whose events are its escrow's", { source: "paylink" }, false],
    [
      "a ticket registration's burn, which is the account's",
      { source: "paylink", intent: "registration" },
      true,
    ],
  ] as const)("counts the data as readable for %s", (_, over, readable) => {
    const burn = provenBurn(1, { finalizationRequest: undefined, ...over })
    const facts = releaseFacts(burn, NO_OPERATIONS)
    expect(facts.hasFinalizationData).toBe(readable)
  })
})
