/**
 * A bell's flow: its toasts, one at a time on the page clock and none while held, the read marks a closing panel
 * leaves, and the list's commands. A bell for a page that is not the wallet reads its scope from
 * the latest render, and lists again when the scope's key changes.
 */
import {
  bestEffort,
  clockPasses,
  memoryStore,
  notificationsStamped,
  selectNotifications,
  type NotificationEntry,
  type Page,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import type { Bell } from "../../notifications/notifications"
import { toastsTransition, type Toasts, type ToastsEvent } from "../../notifications/toasts"
import { operationIdOf } from "../../operations/operationEntries"

/** How long a toast shows before the next one. */
const TOAST_MS = 8000

/**
 * What one bell shows, for a page that is not the wallet: the entries and running operations it may
 * list, count and toast. Everything else in the store is left untouched by that bell.
 */
export interface NotificationScope {
  /** Names what the scope admits: another key is another scope. */
  key: string
  entry: (entry: NotificationEntry) => boolean
  operation: (operationId: string) => boolean
}

/**
 * What the bell lists: this scope's running operations, and the entries read off the records and
 * events, newest first. `stamped`: every listed entry has its first showing saved.
 */
export function selectBellList(
  { sources, state, events, stamped, now }: Bell,
  scope?: NotificationScope,
) {
  const running = sources.operations.running.filter(
    (op) => !scope || scope.operation(op.operationId),
  )
  const entries = selectNotifications(
    { ...sources, operations: { ...sources.operations, running } },
    state,
    events,
    now,
  ).filter((e) => !scope || scope.entry(e))
  return {
    running,
    entries,
    state,
    stamped: notificationsStamped(sources, state, events, now, stamped),
  }
}

export interface BellDeps {
  session: Pick<Session, "bell" | "notifications" | "operations">
  /** Whether the notifications panel is open. */
  open: ReadonlyStore<boolean>
  clock: Pick<Page, "now" | "seconds">
}

export interface BellInputs {
  scope?: NotificationScope
  /** Whether an open sheet or the keep-open notice holds the toasts. */
  held: boolean
}

export type BellFlow = ReturnType<typeof openBellFlow>

/** Actions route an operation's entry to its record, and every other entry to the bell's store. */
export function openBellFlow({ session, open, clock }: BellDeps, latest: () => BellInputs) {
  const { bell, notifications, operations } = session
  // Entries first seen after the bell mounted pop a toast; the backlog stays behind the bell.
  const since = clock.now()
  const state = memoryStore<Toasts>({
    seen: null,
    backlog: new Map(),
    queue: [],
    open: open.get(),
    held: latest().held,
  })
  const dispatch = (event: ToastsEvent) => state.set(toastsTransition(state.get(), event))
  const list = () => selectBellList(bell.get(), latest().scope)
  const relist = () => {
    const { entries, state: rows, stamped } = list()
    const hydrated = operations.view.get().loaded && stamped
    dispatch({
      type: "list",
      entries,
      state: rows,
      hydrated,
      open: open.get(),
      held: latest().held,
      since,
    })
  }
  const read = (operationId: string) =>
    void bestEffort("unknown", operations.apply(operationId, { type: "read", at: clock.now() }))
  const dismiss = (id: string) => {
    const operationId = operationIdOf(id)
    if (!operationId) return void bestEffort("unknown", notifications.dismiss([id]))
    void bestEffort(
      "unknown",
      operations.apply(operationId, { type: "dismissed", at: clock.now() }),
    )
  }
  const markAllRead = () => {
    const { entries, state: rows } = list()
    const unread = entries.filter((e) => !e.read).map((e) => e.id)
    if (!latest().scope) unread.push(...rows.keys())
    void bestEffort("unknown", notifications.markRead(unread.filter((id) => !operationIdOf(id))))
    for (const id of unread) {
      const operationId = operationIdOf(id)
      if (operationId) read(operationId)
    }
  }
  return {
    state: state.readonly,
    /**
     * Lists again under the latest scope and hold. The Stores the flow watches don't change with
     * either, so a new one reaches the toasts only through this.
     */
    relist,
    dismiss,
    /**
     * Opening an entry: an operation's is marked read, and so are the old-version funds row and a
     * waiting upgrade's, which stay while those do, and a contact's request, which stays to say
     * once it is paid. Any other is cleared.
     */
    opened(entry: NotificationEntry) {
      const operationId = operationIdOf(entry.id)
      if (operationId) read(operationId)
      else if (
        entry.target.type === "migration.residuals" ||
        entry.target.type === "migration.run" ||
        entry.target.type === "request.pay"
      )
        void bestEffort("unknown", notifications.markRead([entry.id]))
      else if (!entry.pending) void bestEffort("unknown", notifications.dismiss([entry.id]))
    },
    /** Running operations and live rows stay: their work has not ended. */
    clearAll() {
      for (const e of list().entries) if (!e.pending) dismiss(e.id)
      if (!latest().scope) void bestEffort("unknown", operations.dismissEnded())
    },
    /** The head toast has shown: the next one, if any, takes its place. */
    dropToast: () => dispatch({ type: "shown" }),
    start(signal: AbortSignal) {
      let wasOpen = open.get()
      let beat: { head: NotificationEntry; stop: () => void } | undefined
      const stopBeat = () => {
        beat?.stop()
        beat = undefined
      }
      // The head toast leaves on the first tick at or past its time; a new head starts its own, and
      // a held one starts its whole time again once released.
      const arm = () => {
        const { queue, held } = state.get()
        const head = held ? undefined : queue[0]
        if (beat?.head === head) return
        stopBeat()
        if (!head) return
        const toast = new AbortController()
        void clockPasses(clock.seconds, clock.now() + TOAST_MS, toast.signal).then(
          (passed) => passed && dispatch({ type: "shown" }),
        )
        beat = { head, stop: () => toast.abort() }
      }
      const offs = [
        state.subscribe(arm),
        bell.subscribe(relist),
        operations.view.subscribe(relist),
        // Every close, from the bell, the panel or the shell, marks what the list showed read.
        open.subscribe(() => {
          if (wasOpen && !open.get()) markAllRead()
          wasOpen = open.get()
          relist()
        }),
      ]
      relist()
      arm()
      signal.addEventListener(
        "abort",
        () => {
          for (const off of offs) off()
          stopBeat()
        },
        { once: true },
      )
    },
  }
}
