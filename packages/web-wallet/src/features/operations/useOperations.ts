/**
 * The open session's Operations as the views read them: each hook reads the stores through
 * `useStore` and narrows them with wallet-features' Selectors.
 */
import {
  memoryStore,
  userFlowActive,
  type OperationRecord,
  type Operations,
  type RecordSet,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  currentOperation,
  selectKeepOpenNotice,
  selectTabLine,
  type KeepOpenNotice,
  type KeepOpenShown,
  type TabLine,
} from "@obsidion/wallet-features/operations/operations"
import { useState } from "react"
import { openedSession, useSession } from "../../session/session"

const NONE: Pick<Operations, "view" | "live" | "running" | "tabBound"> = {
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1778
  view: memoryStore<RecordSet<OperationRecord>>({ records: [], loaded: false, failed: false })
    .readonly,
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1778
  live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1778
  running: memoryStore<readonly OperationRecord[]>([]).readonly,
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1778
  tabBound: memoryStore<OperationRecord | undefined>(undefined).readonly,
}

/** The open session's operations; none before boot opens one. */
const useOperations = () => useStore(openedSession)?.operations ?? NONE

export function useOperationsInProgress(): readonly OperationRecord[] {
  return useStore(useOperations().running)
}

export function useTabBoundOperation(): OperationRecord | undefined {
  return useStore(useOperations().tabBound)
}

/** Whether a user flow runs: transaction buttons disable instead of letting `sendTx` throw. */
export const useUserFlowActive = (): boolean =>
  useStore(useSession().page.prover.state, userFlowActive)

export function useLeavingLosesTransaction(): boolean {
  return !!useTabBoundOperation()
}

const NO_CLOCK = memoryStore(0).readonly

/** {@link selectKeepOpenNotice} over the session, with the time and what it last showed. */
export function useKeepOpenNotice(): KeepOpenNotice | undefined {
  const { operations, page } = useSession()
  const [shown, show] = useState<KeepOpenShown>()
  const counting = shown?.safeAt !== undefined
  const tick = useStore(counting ? page.seconds : NO_CLOCK)
  const next = selectKeepOpenNotice(
    useStore(operations.tabBound),
    useStore(operations.view).records,
    shown,
    counting ? tick : page.now(),
  )
  if (next.shown !== shown) show(next.shown)
  return next.notice
}

export function useTabLine(operationId: string | undefined): TabLine | undefined {
  const operations = useOperations()
  return selectTabLine(useStore(operations.view).records, useStore(operations.live), operationId)
}

export function useCurrentOperation(): OperationRecord | undefined {
  const operations = useOperations()
  return currentOperation(useStore(operations.running), useStore(operations.live))
}
