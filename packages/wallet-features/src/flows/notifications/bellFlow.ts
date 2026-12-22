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

const TOAST_MS = 8000

export interface NotificationScope {
  key: string
  entry: (entry: NotificationEntry) => boolean
  operation: (operationId: string) => boolean
}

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
  open: ReadonlyStore<boolean>
  clock: Pick<Page, "now" | "seconds">
}

export interface BellInputs {
  scope?: NotificationScope
  held: boolean
}

export type BellFlow = ReturnType<typeof openBellFlow>

export function openBellFlow({ session, open, clock }: BellDeps, latest: () => BellInputs) {
  const { bell, notifications, operations } = session
  const since = clock.now()
  const state = memoryStore<Toasts>({
    seen: null,
    backlog: new Map(),
    queue: [],
    open: open.get(),
    held: latest().held,
    openedEntry: false,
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
    relist,
    dismiss,
    opened(entry: NotificationEntry) {
      dispatch({ type: "entryOpened" })
      const operationId = operationIdOf(entry.id)
      if (operationId) read(operationId)
      else void bestEffort("unknown", notifications.markRead([entry.id]))
    },
    clearAll() {
      for (const e of list().entries) if (!e.pending) dismiss(e.id)
      if (!latest().scope) void bestEffort("unknown", operations.dismissEnded())
    },
    dropToast: () => dispatch({ type: "shown" }),
    start(signal: AbortSignal) {
      let wasOpen = open.get()
      let beat: { head: NotificationEntry; stop: () => void } | undefined
      const stopBeat = () => {
        beat?.stop()
        beat = undefined
      }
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
        open.subscribe(() => {
          if (wasOpen && !open.get() && !state.get().openedEntry) markAllRead()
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
