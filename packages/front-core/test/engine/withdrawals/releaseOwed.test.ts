/**
 * Whether a burn's release is owed a request, and as which attempt. A request that can still run
 * owes nothing, an expired one owes the next attempt, a first request owes a second once its
 * release is late, and a burn that no tx requested for owes its first once a relayer has had its
 * time. Nothing is owed before the proof, without the finalization data a request is built from, or
 * once the burn is too old for a relayer to run it.
 */
import { describe, expect, it } from "vitest"
import { WITHDRAWAL_DELAYED_THRESHOLD_MS } from "../../../src/core/services/bridge/withdrawalPhases"
import { RELAY_EXPIRY_MARGIN_MS } from "../../../src/engine/deposits/broadcastRelays"
import { RELAYER_MAX_PENDING_AGE_MS } from "../../../src/engine/moves/moveState"
import {
  UNREQUESTED_RELEASE_WAIT_MS,
  releaseFacts,
  releaseOwed,
  type ReleaseFacts,
} from "../../../src/engine/withdrawals/releaseRequests"
import { BURNED_AT, MINUTE, PROVEN_AT, provenBurn, requestId } from "./releaseFixtures"

/** A request's deadline, in seconds: two hours after the proof. */
const DEADLINE = (PROVEN_AT + 120 * MINUTE) / 1000
const EXPIRED_AT = DEADLINE * 1000 + RELAY_EXPIRY_MARGIN_MS
/** When a release that no relayer has run counts as late. */
const LATE_AT = PROVEN_AT + WITHDRAWAL_DELAYED_THRESHOLD_MS
/** When a burn is too old for a relayer to run. */
const TOO_OLD_AT = BURNED_AT + RELAYER_MAX_PENDING_AGE_MS

const proven = (over: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  burnedAtMs: BURNED_AT,
  provenAtMs: PROVEN_AT,
  hasFinalizationData: true,
  ...over,
})
const requested = (attempt = 0) => proven({ relay: { deadline: DEADLINE, attempt } })

describe("releaseOwed", () => {
  it.each<[string, ReleaseFacts, number, { attempt: number } | undefined]>([
    ["nothing while the burn's own request can still run", requested(), LATE_AT - 1, undefined],
    [
      "a second request once the release under the first is late",
      requested(),
      LATE_AT,
      { attempt: 1 },
    ],
    [
      "nothing for a late release whose second request can still run",
      requested(1),
      LATE_AT,
      undefined,
    ],
    ["nothing for a margin past the latest deadline", requested(1), EXPIRED_AT, undefined],
    ["the next attempt once the margin is over", requested(1), EXPIRED_AT + 1, { attempt: 2 }],
    ["the attempt after an expired retry", requested(2), EXPIRED_AT + 1, { attempt: 3 }],
    [
      "a second request for a first that expired before its release was late",
      proven({ relay: { deadline: DEADLINE, attempt: 0 }, provenAtMs: EXPIRED_AT }),
      EXPIRED_AT + 1,
      { attempt: 1 },
    ],
    [
      "nothing for an unrequested burn while a relayer has its time",
      proven(),
      PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS - 1,
      undefined,
    ],
    [
      "the first attempt for an unrequested burn once that time is over",
      proven(),
      PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS,
      { attempt: 0 },
    ],
    [
      "nothing before the burn is proven",
      proven({ provenAtMs: undefined }),
      PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS,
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
      PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS,
      undefined,
    ],
    [
      "a second request for a late release just before the burn is too old",
      proven({ relay: { deadline: TOO_OLD_AT / 1000 + 3_600, attempt: 0 } }),
      TOO_OLD_AT - 1,
      { attempt: 1 },
    ],
    [
      "nothing for a late release once the burn is too old for a relayer to run",
      proven({ relay: { deadline: TOO_OLD_AT / 1000 + 3_600, attempt: 0 } }),
      TOO_OLD_AT,
      undefined,
    ],
    ["nothing for an expired request of a burn that old", requested(1), TOO_OLD_AT, undefined],
    ["nothing for an unrequested burn that old", proven(), TOO_OLD_AT, undefined],
  ])("owes %s", (_, burn, now, owed) => {
    expect(releaseOwed(burn, now)).toEqual(owed)
  })
})

describe("releaseFacts", () => {
  it("reads a proven burn's request, its times and its finalization data off its record", () => {
    const relay = { requestId: requestId(1), deadline: DEADLINE, attempt: 2 }
    expect(releaseFacts(provenBurn(1, { relay }))).toEqual({
      relay,
      burnedAtMs: BURNED_AT + 1,
      provenAtMs: PROVEN_AT,
      hasFinalizationData: true,
    })
  })

  it.each([
    ["a burn still waiting for its proof", { phase: "awaiting_proven" }],
    ["a mined burn", { phase: "l2_mined" }],
    ["a released burn", { phase: "done" }],
  ] as const)("counts %s as unproven", (_, over) => {
    expect(releaseFacts(provenBurn(1, over)).provenAtMs).toBeUndefined()
  })

  it("dates a burn with no mined time, and a proof no build timed, by the burn's start", () => {
    expect(releaseFacts(provenBurn(1, { minedAt: undefined })).burnedAtMs).toBe(BURNED_AT + 1)
    expect(releaseFacts(provenBurn(1, { phaseEnteredAt: undefined })).provenAtMs).toBe(
      BURNED_AT + 1,
    )
  })

  it("counts a rebuilt burn's proof from when this device saw it, and its data as readable", () => {
    // The record keeps no request, and the burn's own may still run: the wait starts here.
    const rebuilt = provenBurn(1, { rebuilt: true, finalizationRequest: undefined })
    expect(releaseFacts(rebuilt)).toEqual({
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
    const facts = releaseFacts(provenBurn(1, { finalizationRequest: undefined, ...over }))
    expect(facts.hasFinalizationData).toBe(readable)
  })
})
