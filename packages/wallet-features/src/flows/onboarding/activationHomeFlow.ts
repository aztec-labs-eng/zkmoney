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

export interface ActivationHomeState {
  renewing: boolean
  outcome?: "renewed" | "taken" | "failed"
}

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
  asked: Pick<Store<boolean>, "get" | "set" | "subscribe">
  gone: ReadonlyStore<boolean>
  path: () => string
  now: () => number
  report: (error: unknown) => void
}) {
  const state = memoryStore<ActivationHomeState>({ renewing: false })
  const settleTag = () => {
    const record = openRegistration(session)?.record
    if (!record || registrationTagConfirmed(session, record)) return
    const { records } = session.registrations.view.get()
    const terms = claimRecord(records, record.account, record.tag)?.terms
    if (signedWithoutSchedule(terms) && !session.registrationAsk.get()?.chainSchedule) return
    void bestEffort("unknown", session.confirmTag(record))
  }
  const renew = async (lapsed: PendingRegistrationRecord) => {
    if (!session.account) throw new WalletError("wallet.notReady")
    const [wallet, account] = await Promise.all([session.wallet.ready(), session.account.ready()])
    const keys = await collectOnboardingKeys(session, account)
    return renewRegistrationQuote(session, front, lapsed, (record) =>
      retrySignDeps(session, keys, wallet.networkId, record),
    )
  }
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
      follow(shown)
      if (shown) void opened()
      signal.addEventListener("abort", () => {
        off()
        offAsked()
        follow(false)
        if (path() !== at) asked.set(false)
      })
    },
    activate() {
      asked.set(true)
    },
  }
}
