/** The views' reads of the open session's operations; the lifecycle itself is front-core's. */
import {
  currentOperation,
  memoryStore,
  userFlowActive,
  useStore,
  type OperationRecord,
  type Operations,
  type RecordSet,
} from "@obsidion/front-core"
import { useState } from "react"
import { openedSession, useSession } from "../../session/session"
import { flowCopy } from "./operationCopy"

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

/** Whether the tab may close for one operation: `keep` while this page proves it, `safe` once sent. */
export type TabLine = "keep" | "safe"

export function tabLineOf(record: OperationRecord | null, live: boolean): TabLine | undefined {
  if (record?.state === "sent") return "safe"
  return record?.state === "local" && live ? "keep" : undefined
}

/** How long the keep-open notice says the tab may close before it goes. */
export const SAFE_SHOWN_MS = 4000

const NO_CLOCK = memoryStore(0).readonly

/**
 * The operation this tab proves, and its tab line: `keep` while it binds the tab, then `safe` for a
 * moment once it is sent. A failed or cancelled one shows nothing: its flow and the bell report it.
 */
export function useKeepOpenNotice(): { operation: OperationRecord; line: TabLine } | undefined {
  const { operations, page } = useSession()
  const bound = useStore(operations.tabBound)
  const { records } = useStore(operations.view)
  const [shown, show] = useState<{ id: string; safeAt?: number }>()
  if (bound && bound.operationId !== shown?.id) show({ id: bound.operationId })
  const operation = bound ?? records.find((r) => r.operationId === shown?.id)
  const sent = !bound && (operation?.state === "sent" || operation?.state === "settled")
  if (sent && shown?.safeAt === undefined) show({ id: operation.operationId, safeAt: page.now() })
  const now = useStore(shown?.safeAt === undefined ? NO_CLOCK : page.seconds)
  const safe = sent && (shown?.safeAt === undefined || now - shown.safeAt < SAFE_SHOWN_MS)
  if (!bound && shown && !safe) show(undefined)
  if (bound) return { operation: bound, line: "keep" }
  return operation && safe ? { operation, line: "safe" } : undefined
}

export function useTabLine(operationId: string | undefined): TabLine | undefined {
  const operations = useOperations()
  const { records } = useStore(operations.view)
  const live = useStore(operations.live)
  if (!operationId) return undefined
  return tabLineOf(
    records.find((r) => r.operationId === operationId) ?? null,
    live.has(operationId),
  )
}

export function useCurrentOperation(): OperationRecord | undefined {
  const operations = useOperations()
  return currentOperation(useStore(operations.running), useStore(operations.live))
}

/** A transaction button's label while another transaction proves, named after it. */
export function useBusyLabel(): string {
  const current = useCurrentOperation()
  return current ? flowCopy(current.flow).busy : "Another transaction in progress…"
}
