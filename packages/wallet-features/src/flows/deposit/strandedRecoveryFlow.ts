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
  checking: boolean
  failure?: unknown
  found?: StrandedToken | StrandedFrozenDeposit
  resume?: { asked: StrandedCheck; from: number }
}

export type StrandedRecoveryEvent =
  | { type: "checking" }
  | { type: "failed"; failure: unknown; resume?: StrandedRecoveryState["resume"] }
  | { type: "found"; found: StrandedToken | StrandedFrozenDeposit }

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

export interface StrandedCheck {
  sipa: Address
  token: Address
  previousVersion: boolean
}

export interface StrandedRecoveryDeps {
  session: StrandedSession
  networkId: ReadonlyStore<string | undefined>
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
