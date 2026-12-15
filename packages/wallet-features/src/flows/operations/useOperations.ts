/**
 * The open session's Operations as the views read them: each hook reads the stores through
 * `useStore` and narrows them with wallet-features' Selectors.
 */
import { useState } from "react"
import {
  memoryStore,
  userFlowActive,
  type OperationRecord,
  type Operations,
  type Page,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
  type Session,
  type Store,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import {
  currentOperation,
  selectKeepOpenNotice,
  userPartOver,
  selectTabLine,
  type KeepOpenNotice,
  type KeepOpenShown,
  type TabLine,
} from "../../operations/operations"

type OperationReads = Pick<Operations, "view" | "live" | "running" | "tabBound">

/** The open session, whose operations the hooks read; null before boot opens one. */
export type OpenSession = { operations: OperationReads } | null

const NONE: Readonly<OperationReads> = {
  view: memoryStore<RecordSet<OperationRecord>>({ records: [], loaded: false, failed: false })
    .readonly,
  live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
  running: memoryStore<readonly OperationRecord[]>([]).readonly,
  tabBound: memoryStore<OperationRecord | undefined>(undefined).readonly,
}

/** The open session's operations; none before boot opens one. */
const operationsOf = (session: OpenSession) => session?.operations ?? NONE

export function useOperationsInProgress(session: OpenSession): readonly OperationRecord[] {
  return useStore(operationsOf(session).running)
}

export function useTabBoundOperation(session: OpenSession): OperationRecord | undefined {
  return useStore(operationsOf(session).tabBound)
}

/** Whether a user flow runs: transaction buttons disable instead of letting `sendTx` throw. */
export const useUserFlowActive = (session: { page: Pick<Page, "prover"> }): boolean =>
  useStore(session.page.prover.state, userFlowActive)

export function useLeavingLosesTransaction(session: OpenSession): boolean {
  return !!useTabBoundOperation(session)
}

/**
 * Whether the Reload prompt shows: the page is out of date, Later was not chosen, and a reload
 * would end no transaction. `later` hides it on every screen for the rest of the page.
 */
export function useReloadAsked(
  page: { chain: { outOfDate: ReadonlyStore<QueryState<boolean>> }; reloadLater: Store<boolean> },
  session: OpenSession,
): { asked: boolean; later(): void } {
  const outOfDate = useStore(page.chain.outOfDate, (s) => s.status === "ready" && s.value)
  const later = useStore(page.reloadLater)
  const losesTransaction = useLeavingLosesTransaction(session)
  return {
    asked: outOfDate && !later && !losesTransaction,
    later: () => page.reloadLater.set(true),
  }
}

const NO_CLOCK = memoryStore(0).readonly

/** {@link selectKeepOpenNotice} over the session, with the time and what it last showed. */
export function useKeepOpenNotice(
  session: Pick<Session, "operations"> & { page: Pick<Page, "seconds" | "now" | "prover"> },
): KeepOpenNotice | undefined {
  const { operations, page } = session
  const [shown, show] = useState<KeepOpenShown>()
  const counting = shown?.safeAt !== undefined
  const tick = useStore(counting ? page.seconds : NO_CLOCK)
  const { records } = useStore(operations.view)
  const over = userPartOver(
    records,
    useStore(operations.live),
    useStore(page.prover.progress, (p) => p.signing),
  )
  const bound = useStore(operations.tabBound)
  // While the user's part runs again, such as a second passkey prompt, the notice steps aside.
  const next =
    bound && !over
      ? { notice: undefined, shown: undefined }
      : selectKeepOpenNotice(bound, records, shown, counting ? tick : page.now())
  if (next.shown !== shown) show(next.shown)
  return next.notice
}

export function useTabLine(
  session: OpenSession,
  operationId: string | undefined,
): TabLine | undefined {
  const operations = operationsOf(session)
  return selectTabLine(useStore(operations.view).records, useStore(operations.live), operationId)
}

export function useCurrentOperation(session: OpenSession): OperationRecord | undefined {
  const operations = operationsOf(session)
  return currentOperation(useStore(operations.running), useStore(operations.live))
}
