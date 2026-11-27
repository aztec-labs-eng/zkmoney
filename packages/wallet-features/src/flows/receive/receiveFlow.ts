/**
 * Receive's screen: the amount and note typed onto the visit's code, minted once the form settles,
 * and what paid the code. A payment shows its receipt and wakes the code's Task for the next code.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  bestEffort,
  debounced,
  derived,
  memoryStore,
  normalizeAmountInput,
  parseRequestAmount,
  type ContactRow,
  type ReadonlyStore,
  type ReceiveCode,
  type Session,
} from "@obsidion/front-core/headless"
import { clearCode, openCode, setCodeAmount, type CodeDeps } from "../../receive/receiveCode"
import type { CodeWrite } from "./receiveCodeTask"
import {
  RECEIVE_SCREEN,
  codeFormKey,
  receiveScreenTransition,
  type ReceiveScreenEvent,
  type ReceiveScreenState,
} from "./receiveTransition"
import { ethereumPayment, watchRequestPayment, type PaidCode } from "./watchRequestPayment"

/** Typing settles for this long before the code is minted again. */
const SETTLE_MS = 800

export interface ReceiveInputs {
  /** The account's contacts: a private payment names its payer from them. */
  contacts: readonly ContactRow[]
}

/** Dev demo: what stands in for the wallet's code, and a payment to show. */
export type ReceiveDemo = () => Promise<{ deps: CodeDeps; payment?: PaidCode }>

export type ReceiveSession = Pick<
  Session,
  "receiveCode" | "transfers" | "sipaDeposits" | "requests" | "wake"
> & {
  /** Read while a code's address waits for a payment, so the rail checks it on its watch cadence. */
  sipaPipeline: Pick<NonNullable<Session["sipaPipeline"]>, "observedAt"> | null
}

export interface ReceiveView extends ReceiveScreenState {
  /** The visit's code, once it resolved. */
  code?: ReceiveCode
}

export interface ReceiveFlow {
  state: ReadonlyStore<ReceiveView>
  setAmount(value: string): void
  setNote(value: string): void
  /** Drops the code's amount and note. */
  clearAmount(): Promise<void>
  /** Leaves the receipt for the next code. */
  showCode(): void
  start(signal: AbortSignal): void
}

/** The form's amount: empty is any amount, and null is one that doesn't read. */
const formAmount = (amount: string) => (amount.trim() ? parseRequestAmount(amount) : 0)

export function openReceiveFlow(
  { session, demo }: { session: ReceiveSession; demo?: ReceiveDemo },
  latest: () => ReceiveInputs,
): ReceiveFlow {
  const work = session.receiveCode
  if (!work) throw new WalletError("wallet.notReady", "no account session")
  const { visits } = work
  const screen = memoryStore(RECEIVE_SCREEN)
  const dispatch = (event: ReceiveScreenEvent) =>
    screen.set(receiveScreenTransition(screen.get(), event))
  /** The dev demo's stand-in for the wallet's code, once loaded. */
  let standIn: CodeDeps | undefined
  const write = (change: CodeWrite) => {
    const deps = standIn ?? work.deps()
    if (!deps) return Promise.reject(new WalletError("wallet.notReady", "no code deps"))
    return work.write(deps, change)
  }
  /** The typed form's key, while the visit shows a code and the amount reads. */
  const typed = derived([screen.readonly, visits.visit], (s, v) => {
    const amount = formAmount(s.amount)
    return v.code && amount !== null ? codeFormKey(amount, s.note) : undefined
  })
  const submit = (key: string | undefined) => {
    if (key === undefined || key === screen.get().applied) return
    dispatch({ type: "submit", key })
    const { amount, note } = screen.get()
    const parsed = formAmount(amount)
    const form = { amountInput: parsed ? String(parsed) : "", noteInput: note }
    void write((deps, now) => setCodeAmount(deps, form, now)).then(
      () => dispatch({ type: "submitted" }),
      () => dispatch({ type: "submitFailed" }),
    )
  }
  const paid = (code: ReceiveCode, found: Omit<PaidCode, "hadAddress">) => {
    visits.apply({ type: "paid", visit: visits.visit.get().id, requestId: code.requestId })
    dispatch({ type: "paid", payment: { ...found, hadAddress: !!code.address } })
    void session.wake(work.task)
  }
  /** Watches the code for its payment: a receive carrying its request id, or a deposit to its address. */
  const watch = (code: ReceiveCode): (() => void) => {
    const stops = [
      watchRequestPayment(code, {
        session,
        contacts: () => latest().contacts,
        onPaid: (found) => paid(code, found),
      }),
    ]
    const address = code.address?.toLowerCase()
    if (address && !demo) {
      const { sipaDeposits, sipaPipeline } = session
      const check = () => {
        const record = sipaDeposits.view
          .get()
          .records.find((r) => r.sipaAddress.toLowerCase() === address)
        const found = ethereumPayment(code, record)
        if (found) paid(code, found)
      }
      stops.push(sipaDeposits.view.subscribe(check))
      if (sipaPipeline) stops.push(sipaPipeline.observedAt.subscribe(() => {}))
      check()
    }
    return () => stops.forEach((stop) => stop())
  }
  return {
    state: derived(
      [screen.readonly, visits.visit],
      (s, v): ReceiveView => ({ ...s, code: v.code }),
    ),
    setAmount: (value) => dispatch({ type: "amount", value: normalizeAmountInput(value) }),
    setNote: (value) => dispatch({ type: "note", value }),
    async clearAmount() {
      if (standIn ?? work.deps()) await write(clearCode)
    },
    showCode() {
      dispatch({ type: "receiptSeen" })
      visits.apply({ type: "receiptSeen", visit: visits.visit.get().id })
    },
    start(signal) {
      let shown: ReceiveCode | undefined
      let watched: ReceiveCode | undefined
      let unwatch = () => {}
      const follow = () => {
        const { code } = visits.visit.get()
        if (code !== shown) {
          shown = code
          if (code) dispatch({ type: "code", code })
        }
        const next = screen.get().payment ? undefined : code
        if (next === watched) return
        unwatch()
        watched = next
        unwatch = next ? watch(next) : () => {}
      }
      const settled = debounced(typed, SETTLE_MS, { from: undefined })
      /** A form typed back to the settled one gets no new settled key, so it is minted at once. */
      const submitSettled = () => {
        const { key } = settled.get()
        if (key === typed.get()) submit(key)
      }
      const stops = [
        visits.visit.subscribe(follow),
        screen.subscribe(follow),
        settled.subscribe(submitSettled),
        typed.subscribe(submitSettled),
        () => unwatch(),
      ]
      signal.addEventListener("abort", () => stops.forEach((stop) => stop()))
      follow()
      if (!demo) return
      void bestEffort(
        "unknown",
        demo().then(({ deps, payment }) => {
          if (signal.aborted) return
          standIn = deps
          if (payment) dispatch({ type: "paid", payment })
          return write(openCode)
        }),
      )
    },
  }
}
