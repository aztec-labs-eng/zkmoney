// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { ObsidionAccount } from "@obsidion/sdk"
import {
  BROADCAST_WAIT_MS,
  BroadcastDeferred,
  type BroadcastJobOf,
} from "../../src/engine/sipaBroadcasts"
import {
  RESUME_TRANSIENT_RETRY_MS,
  startOxideRegistrationSession,
  type RegistrationBroadcastPayload,
} from "../../src/oxide/oxideRegistration"
import {
  registrationBroadcastExecutor,
  type RegistrationExecutorDeps,
} from "../../src/oxide/registrationExecutor"
import { CLAIM, L2, OWNER, SIPA, resumeDeps, sessionDeps, signDeps } from "./oxideRegistrationFakes"

const NOW = 1_700_000_000_000
/** A re-issued claim's hold, which the stored terms follow. */
const HOLD = 1_800_000_000
const JOB = {
  address: SIPA,
  source: { type: "registration", account: OWNER },
} as never as BroadcastJobOf<"registration">

const accountAt = (l2: string) =>
  ({ getAddress: () => ({ toString: () => l2 }) } as never as ObsidionAccount)

/** The record a session at SIPA started and the payload it signed, behind the executor. */
async function registration(overrides: Partial<RegistrationExecutorDeps> = {}) {
  const session = sessionDeps()
  const started = await startOxideRegistrationSession(session.deps)
  if (started.status !== "awaiting_deposit") throw new Error("unreachable")
  const resume = resumeDeps((await session.at(SIPA))!)
  const signDomain = vi.fn(async () => ({ ...CLAIM, hold: { deadline: String(HOLD) } }))
  const sign = signDeps(signDomain)
  const owner = { account: accountAt(L2), signDeps: vi.fn(async () => sign) }
  const rebuildDeps = vi.fn(async () => resume.deps)
  const unlocked = vi.fn(async (): Promise<typeof owner | undefined> => owner)
  const send = vi.fn(async (..._args: unknown[]) => "0xtx")
  const broadcaster = vi.fn(async (..._args: unknown[]) => send)
  const broadcastSeen = vi.fn(async (..._args: unknown[]) => false)
  const registrationPayloads = new Map<string, RegistrationBroadcastPayload>()
  const executor = registrationBroadcastExecutor({
    registrationPayloads,
    registrations: resume.registrations,
    unlocked,
    resumeDeps: rebuildDeps,
    reportSchedule: () => {},
    now: () => NOW,
    records: () => [resume.record],
    broadcastSeen,
    broadcaster,
    ...overrides,
  })
  return {
    ...resume,
    signDomain,
    rebuildDeps,
    payload: started.payload,
    registrationPayloads,
    owner,
    unlocked,
    send,
    broadcaster,
    broadcastSeen,
    executor,
  }
}

const deferral = (attempt: Promise<unknown>) =>
  attempt.then(
    () => expect.fail("sent"),
    (err: unknown) => {
      expect(err).toBeInstanceOf(BroadcastDeferred)
      return err as BroadcastDeferred
    },
  )

describe("registrationBroadcastExecutor", () => {
  it("sends the session's own payload on the first attempt, re-signing nothing", async () => {
    const r = await registration()
    r.registrationPayloads.set(SIPA, r.payload)
    expect(await r.executor.send(JOB, {})).toBe("0xtx")
    expect(r.broadcaster).toHaveBeenCalledWith(r.owner.account, "alice")
    expect(r.send).toHaveBeenCalledWith(r.payload, {})
    expect(r.owner.signDeps).not.toHaveBeenCalled()
    expect((await r.at(SIPA))?.retries).toBe(0)
    expect((await r.at(SIPA))?.broadcast).toBe(true)
    expect(r.registrationPayloads.has(SIPA)).toBe(false)
  })

  it("rebuilds a later attempt once the wallet the record belongs to is unlocked", async () => {
    const r = await registration()
    r.unlocked
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...r.owner, account: accountAt(`0x${"ce".repeat(32)}`) })
    const locked = { until: NOW + BROADCAST_WAIT_MS, wait: "unlock" }
    expect(await deferral(r.executor.send(JOB, {}))).toMatchObject(locked)
    expect(await deferral(r.executor.send(JOB, {}))).toMatchObject(locked)
    expect(r.owner.signDeps).not.toHaveBeenCalled()
    expect(r.send).not.toHaveBeenCalled()

    await r.executor.send(JOB, {})
    expect(r.owner.signDeps).toHaveBeenCalledWith(r.record)
    expect(r.send).toHaveBeenCalledWith(r.payload, {})
    expect((await r.at(SIPA))?.retries).toBe(1)
    await vi.waitFor(async () => expect((await r.at(SIPA))?.terms?.deadline).toBe(HOLD))
  })

  const lapse = BigInt(NOW / 1000)
  it.each([
    [
      "claim",
      (p: RegistrationBroadcastPayload) => ({
        ...p,
        domainAuth: { ...p.domainAuth, deadline: lapse },
      }),
    ],
    [
      "signed terms",
      (p: RegistrationBroadcastPayload) => ({
        ...p,
        signedTerms: { ...p.signedTerms, deadline: lapse },
      }),
    ],
  ])("defers a payload whose %s lapsed until a rebuild replaces it", async (_, lapsed) => {
    const r = await registration()
    r.registrationPayloads.set(SIPA, lapsed(r.payload))
    r.deposits.scheduleFee.mockResolvedValueOnce(2n)
    expect((await deferral(r.executor.send(JOB, {}))).until).toBe(NOW + RESUME_TRANSIENT_RETRY_MS)
    expect(r.send).not.toHaveBeenCalled()

    await r.executor.send(JOB, {})
    expect(r.send).toHaveBeenCalledWith(r.payload, {})
  })

  it("waits without re-signing the claim while this host has no sponsor", async () => {
    const r = await registration({ broadcaster: undefined })
    const lapsed = { ...r.payload, domainAuth: { ...r.payload.domainAuth, deadline: lapse } }
    r.registrationPayloads.set(SIPA, lapsed)
    const waiting = await deferral(r.executor.send(JOB, {}))
    expect(waiting).toMatchObject({ until: NOW + BROADCAST_WAIT_MS, wait: undefined })
    expect(r.owner.signDeps).not.toHaveBeenCalled()
    expect(r.rebuildDeps).not.toHaveBeenCalled()
    expect(r.signDomain).not.toHaveBeenCalled()
    expect(r.registrationPayloads.get(SIPA)).toBe(lapsed)
    expect((await r.at(SIPA))?.retries).toBe(0)
  })

  it("fails the attempt without re-signing the claim when the sponsor refuses", async () => {
    const r = await registration()
    const lapsed = { ...r.payload, domainAuth: { ...r.payload.domainAuth, deadline: lapse } }
    r.registrationPayloads.set(SIPA, lapsed)
    const refused = new WalletError("sponsorship.unconfirmed")
    r.broadcaster.mockRejectedValueOnce(refused)
    await expect(r.executor.send(JOB, {})).rejects.toBe(refused)
    expect(r.owner.signDeps).not.toHaveBeenCalled()
    expect(r.rebuildDeps).not.toHaveBeenCalled()
    expect(r.signDomain).not.toHaveBeenCalled()
    expect(r.send).not.toHaveBeenCalled()
    expect(r.registrationPayloads.get(SIPA)).toBe(lapsed)
    expect((await r.at(SIPA))?.retries).toBe(0)
  })

  it("re-signs a lapsed claim and sends once the sponsor passes its check", async () => {
    const r = await registration()
    r.registrationPayloads.set(SIPA, {
      ...r.payload,
      domainAuth: { ...r.payload.domainAuth, deadline: lapse },
    })
    expect(await r.executor.send(JOB, {})).toBe("0xtx")
    expect(r.broadcaster.mock.invocationCallOrder[0]).toBeLessThan(
      r.owner.signDeps.mock.invocationCallOrder[0]!,
    )
    expect(r.signDomain).toHaveBeenCalledTimes(1)
    expect(r.send).toHaveBeenCalledWith(r.payload, {})
    expect((await r.at(SIPA))?.retries).toBe(1)
  })

  it("stamps a broadcast found on chain and drops the session's payload", async () => {
    const r = await registration()
    r.registrationPayloads.set(SIPA, r.payload)
    r.broadcastSeen.mockResolvedValueOnce(true)
    expect(await r.executor.landed(JOB)).toBe(true)
    expect(r.broadcastSeen).toHaveBeenCalledWith(r.record, undefined)
    await r.executor.onLanded?.(JOB)
    expect((await r.at(SIPA))?.broadcast).toBe(true)
    expect(r.registrationPayloads.has(SIPA)).toBe(false)
  })
})
