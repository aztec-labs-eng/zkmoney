import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  buildRetrySignDeps,
  collectOnboardingKeys,
  memoryStore,
  quoteExpired,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationTerms,
  type Service,
  type Store,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"
import { registrationTagConfirmed } from "../registration/openRegistration"
import { renewRegistrationQuote } from "./renewQuote"
import type { SignupFront, SignupSession } from "./signupFlow"

/** Home's deposit step: whether a lapsed quote is being signed again, and how the last one ended. */
export interface ActivationHomeState {
  renewing: boolean
  outcome?: "renewed" | "taken" | "failed"
}

/**
 * Home's deposit step. Its Activate asks for the deposit sheet, signing a lapsed quote again first;
 * a name now someone else's closes the registration instead. The request goes with Home's route:
 * leaving it, or a registration Home can no longer show, drops it, so the page's loader never
 * waits over another page or over nothing. A restart on the same route, such as a StrictMode
 * replay, keeps it.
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
  }
  front: Pick<SignupFront, "askRules" | "detectionDeps">
  /** The page's request for Home's deposit sheet. */
  asked: Pick<Store<boolean>, "get" | "set">
  /** True once Home has no registration whose deposit sheet it could show. */
  gone: ReadonlyStore<boolean>
  path: () => string
  now: () => number
  report: (error: unknown) => void
}) {
  const state = memoryStore<ActivationHomeState>({ renewing: false })
  /** Re-signs the lapsed quote with the account's own keys. */
  const renew = async (lapsed: PendingRegistrationRecord) => {
    if (!session.account) throw new WalletError("wallet.notReady")
    const [wallet, account] = await Promise.all([session.wallet.ready(), session.account.ready()])
    const keys = await collectOnboardingKeys(session, account)
    return renewRegistrationQuote(session, front, lapsed, () =>
      buildRetrySignDeps(
        session.signup.grantToken(lapsed.tag),
        keys,
        session.page,
        wallet.networkId,
        session.sipaDeposits,
        session.accountRecord,
      ),
    )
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
      signal.addEventListener("abort", () => {
        off()
        if (path() !== at) asked.set(false)
      })
    },
    /** The deposit step's button: the sheet, after a lapsed quote is signed again. */
    async activate(record: PendingRegistrationRecord, terms: RegistrationTerms | null) {
      if (!registrationTagConfirmed(session, record))
        void bestEffort("unknown", session.confirmTag(record))
      asked.set(true)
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
    },
  }
}
