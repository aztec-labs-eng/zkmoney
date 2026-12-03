import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  claimRecord,
  collectOnboardingKeys,
  memoryStore,
  quoteExpired,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationAskFacts,
  type Service,
  type Store,
} from "@obsidion/front-core/headless"
import { retrySignDeps } from "../registration/retrySignDeps"
import type { ObsidionAccount } from "@obsidion/sdk"
import { openRegistration, registrationTagConfirmed } from "../registration/openRegistration"
import { renewRegistrationQuote } from "./renewQuote"
import { signedWithoutSchedule } from "../../registration/registrationAsk"
import type { SignupFront, SignupSession } from "./signupFlow"

/** Home's deposit step: whether a lapsed quote is being signed again, and how the last one ended. */
export interface ActivationHomeState {
  renewing: boolean
  outcome?: "renewed" | "taken" | "failed"
}

/**
 * Home's deposit step, which every way into an unfunded registration opens: Activate, Home's
 * Deposit, a signup or sign-in that hands the sheet over open, and `/claim` with an open record.
 * However the sheet is asked for, its tag is made final unless registrations are paused, and a
 * lapsed quote is signed again before the sheet shows; a name now someone else's closes the
 * registration instead. The request goes with Home's route: leaving it, or a registration Home can
 * no longer show, drops it, so the page's loader never waits over another page or over nothing. A
 * restart on the same route, such as a StrictMode replay, keeps it.
 */
export function openActivationHomeFlow({
  session,
  front,
  asked,
  gone,
  path,
  now,
  report,
}: {
  session: SignupSession & {
    account: Service<ObsidionAccount> | null
    confirmTag(record: PendingRegistrationRecord): Promise<void>
    registrationAsk: ReadonlyStore<RegistrationAskFacts | null>
  }
  front: Pick<SignupFront, "askRules" | "detectionDeps">
  /** The page's request for Home's deposit sheet. */
  asked: Pick<Store<boolean>, "get" | "set" | "subscribe">
  /** True once Home has no registration whose deposit sheet it could show. */
  gone: ReadonlyStore<boolean>
  path: () => string
  now: () => number
  report: (error: unknown) => void
}) {
  const state = memoryStore<ActivationHomeState>({ renewing: false })
  /**
   * Opening the deposit sheet makes its tag final, so its address may be broadcast. A claim that
   * leaves the price to the deployment waits for the deployment's schedule: while it prices nothing,
   * registrations are paused and the tag stays the user's to change.
   */
  const settleTag = () => {
    const record = openRegistration(session)?.record
    if (!record || registrationTagConfirmed(session, record)) return
    const { records } = session.registrations.view.get()
    const terms = claimRecord(records, record.account, record.tag)?.terms
    if (signedWithoutSchedule(terms) && !session.registrationAsk.get()?.chainSchedule) return
    void bestEffort("unknown", session.confirmTag(record))
  }
  /** Re-signs the lapsed quote with the account's own keys. */
  const renew = async (lapsed: PendingRegistrationRecord) => {
    if (!session.account) throw new WalletError("wallet.notReady")
    const [wallet, account] = await Promise.all([session.wallet.ready(), session.account.ready()])
    const keys = await collectOnboardingKeys(session, account)
    return renewRegistrationQuote(session, front, lapsed, (record) =>
      retrySignDeps(session, keys, wallet.networkId, record),
    )
  }
  /** The sheet was asked for: its tag is made final, and a lapsed quote is signed again first. */
  const opened = async () => {
    const record = openRegistration(session)?.record
    if (!record) return
    settleTag()
    const { records } = session.registrations.view.get()
    const terms = claimRecord(records, record.account, record.tag)?.terms
    if (!quoteExpired(terms, now()) || state.get().renewing) return
    state.set({ renewing: true })
    try {
      const { taken } = await renew(record)
      if (taken) asked.set(false)
      state.set({ renewing: false, outcome: taken ? "taken" : "renewed" })
    } catch (e) {
      asked.set(false)
      state.set({ renewing: false, outcome: "failed" })
      report(e)
    }
  }
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      const at = path()
      const drop = () => {
        if (gone.get() && asked.get()) asked.set(false)
      }
      const off = gone.subscribe(drop)
      drop()
      // The schedule is followed only while the sheet shows: each read costs L1 calls. A quote that
      // lapses while it shows drops the ask, so it is signed again as when the sheet opened.
      let offAsk: (() => void) | undefined
      const follow = (on: boolean) => {
        offAsk?.()
        offAsk = on ? session.registrationAsk.subscribe(() => void opened()) : undefined
      }
      let shown = asked.get()
      const offAsked = asked.subscribe(() => {
        const on = asked.get()
        if (on !== shown) follow(on)
        if (on && !shown) void opened()
        shown = on
      })
      // A signup or a sign-in hands Home its deposit sheet already open, as Activate would have.
      follow(shown)
      if (shown) void opened()
      signal.addEventListener("abort", () => {
        off()
        offAsked()
        follow(false)
        if (path() !== at) asked.set(false)
      })
    },
    /** The deposit step's button: the sheet. */
    activate() {
      asked.set(true)
    },
  }
}
