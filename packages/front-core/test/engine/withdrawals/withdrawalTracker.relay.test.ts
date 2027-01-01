/**
 * A burn's hash is saved with the relay request its own tx makes for its release, as the first
 * attempt. A tx that makes no request, or more than one withdrawal, names none, and a later hash
 * drops an earlier one's.
 */
import type { RequestedRelay } from "@obsidion/sdk"
import type { Hex } from "viem"
import { afterEach, describe, expect, it } from "vitest"
import { createProver } from "../../../src/engine/runtime/prover"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { trackWithdrawalSubmission } from "../../../src/engine/withdrawals/withdrawalTracker"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import { FINALIZATION_REQUEST, provenBurn, requestId, txHash } from "./releaseFixtures"

const relay = (n: number): RequestedRelay => ({
  requestId: requestId(n),
  deadline: 1_800_085_800n,
  maxCost: 3n * 10n ** 18n,
})

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

/** A burn about to be sent, and the stamp its send saves its hash with. */
async function submitting() {
  const backend = memoryBackend()
  const store = createWithdrawals({ db: openDatabase(backend), now: () => Date.now() })
  await store.ready
  await store.create(
    provenBurn(1, {
      phase: "submitting",
      l2TxHash: undefined,
      withdrawalId: undefined,
      finalizationRequest: undefined,
      phaseEnteredAt: undefined,
      minedAt: undefined,
    }),
  )
  const submission = trackWithdrawalSubmission(
    createProver({ now: () => Date.now() }).progress,
    store,
    "w1",
    "op",
  )
  stops.push(() => submission.stop())
  /** The record as a fresh page reads it. */
  const saved = async () =>
    (await createWithdrawals({ db: openDatabase(backend), now: () => Date.now() }).get("w1"))!
  return { submission, saved }
}

describe("trackWithdrawalSubmission's relay stamp", () => {
  it("saves the request the burn's own tx makes, as the first attempt, with its finalization data", async () => {
    const { submission, saved } = await submitting()
    await submission.stamp(txHash(1), {
      finalizationRequests: [FINALIZATION_REQUEST],
      relays: [relay(1)],
    })
    expect(await saved()).toMatchObject({
      l2TxHash: txHash(1),
      finalizationRequest: FINALIZATION_REQUEST,
      relay: { requestId: requestId(1), deadline: 1_800_085_800, attempt: 0 },
    })
  })

  it.each<[string, readonly RequestedRelay[] | undefined, readonly Hex[]]>([
    ["a tx that requests no release", undefined, [FINALIZATION_REQUEST]],
    ["a tx that requests none of its own", [], [FINALIZATION_REQUEST]],
    [
      "a tx that makes two withdrawals",
      [relay(1), relay(2)],
      [FINALIZATION_REQUEST, FINALIZATION_REQUEST],
    ],
  ])("names no request for %s", async (_, relays, finalizationRequests) => {
    const { submission, saved } = await submitting()
    await submission.stamp(txHash(1), { finalizationRequests, relays })
    expect((await saved()).relay).toBeUndefined()
  })

  it("drops an earlier hash's request when a later tx replaces it", async () => {
    const { submission, saved } = await submitting()
    await submission.stamp(txHash(1), {
      finalizationRequests: [FINALIZATION_REQUEST],
      relays: [relay(1)],
    })
    await submission.stamp(txHash(2), {
      finalizationRequests: [FINALIZATION_REQUEST],
      relays: [relay(2)],
    })
    expect(await saved()).toMatchObject({
      l2TxHash: txHash(2),
      relay: { requestId: requestId(2), attempt: 0 },
    })
    await submission.stamp(txHash(3))
    expect((await saved()).relay).toBeUndefined()
  })
})
