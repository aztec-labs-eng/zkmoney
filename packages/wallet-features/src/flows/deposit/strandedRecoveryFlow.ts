/** The Settings recovery of a token stranded at a deposit address: its check and what it found. */
import type { Address } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import {
  readStrandedToken,
  type OpenSourceChain,
  type StrandedFrozenDeposit,
  type StrandedSession,
  type StrandedToken,
} from "./strandedToken"

export interface StrandedRecoveryState {
  /** A check is out. */
  checking: boolean
  /** Why the last check failed, until the next one starts. */
  failure?: unknown
  /** What the check found: the deposit's exit takes over the modal. */
  found?: StrandedToken | StrandedFrozenDeposit
  /** Where a resolver search for the same address resumes on the next check. */
  resume?: { asked: StrandedCheck; from: number }
}

export type StrandedRecoveryEvent =
  | { type: "checking" }
  | { type: "failed"; failure: unknown; resume?: StrandedRecoveryState["resume"] }
  | { type: "found"; found: StrandedToken | StrandedFrozenDeposit }

/** One check at a time, none once one found the deposit, and a result only for the check out. */
export function strandedRecoveryTransition(
  s: StrandedRecoveryState,
  e: StrandedRecoveryEvent,
): StrandedRecoveryState {
  switch (e.type) {
    case "checking":
      return s.checking || s.found ? s : { checking: true }
    case "failed":
      return s.checking ? { checking: false, failure: e.failure, resume: e.resume } : s
    case "found":
      return s.checking ? { checking: false, found: e.found } : s
  }
}

/** What a check asks: the deposit address, the token at it, and whether to look on the previous version. */
export interface StrandedCheck {
  sipa: Address
  token: Address
  previousVersion: boolean
}

export interface StrandedRecoveryDeps {
  session: StrandedSession
  /** The network the account's deposit addresses are derived for; undefined until it is read. */
  networkId: ReadonlyStore<string | undefined>
  /** The front's opener of the account's chain on a retired tuple. */
  previousVersion: () => OpenSourceChain
  read?: (
    session: StrandedSession,
    sipa: Address,
    token: Address,
    networkId: string,
    previousVersion?: OpenSourceChain,
    resolverFrom?: number,
  ) => Promise<StrandedToken | StrandedFrozenDeposit>
}

const sameCheck = (a: StrandedCheck, b: StrandedCheck) =>
  a.sipa.toLowerCase() === b.sipa.toLowerCase() &&
  a.token.toLowerCase() === b.token.toLowerCase() &&
  a.previousVersion === b.previousVersion

/** The modal's flow: a check reads what the address holds, and a result after the modal closed is dropped. */
export function openStrandedRecoveryFlow({
  session,
  networkId,
  previousVersion,
  read = readStrandedToken,
}: StrandedRecoveryDeps) {
  const state = memoryStore<StrandedRecoveryState>({ checking: false })
  const dispatch = (e: StrandedRecoveryEvent) =>
    state.set(strandedRecoveryTransition(state.get(), e))
  let screen: AbortSignal | undefined
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      screen = signal
    },
    async check(asked: StrandedCheck) {
      const network = networkId.get()
      if (!network) return
      const before = state.get()
      dispatch({ type: "checking" })
      if (state.get() === before) return
      const opener = asked.previousVersion ? previousVersion() : undefined
      const from = before.resume && sameCheck(before.resume.asked, asked) ? before.resume.from : 0
      try {
        const found = await read(session, asked.sipa, asked.token, network, opener, from)
        if (!screen?.aborted) dispatch({ type: "found", found })
      } catch (failure) {
        // Any other failure keeps the place, so the next Continue runs the same pass again.
        const searched =
          failure instanceof WalletError &&
          (failure.code === "recovery.searchIncomplete" ||
            failure.code === "recovery.currentSearchIncomplete")
            ? Number(failure.data?.searched)
            : from
        const resume =
          Number.isSafeInteger(searched) && searched > 0 ? { asked, from: searched } : undefined
        if (!screen?.aborted) dispatch({ type: "failed", failure, resume })
      }
    },
  }
}
