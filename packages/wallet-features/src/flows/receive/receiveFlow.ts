import { WalletError } from "@obsidion/core/errors"
import {
  bestEffort,
  debounced,
  derived,
  memoryStore,
  normalizeAmountInput,
  parseRequestAmount,
  typedAmountBucket,
  type ContactRow,
  type IdentityView,
  type ReadonlyStore,
  type ReceiveCode,
  type Session,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import {
  clearCode,
  codeAmountInput,
  listCode,
  openCode,
  setCodeAmount,
  type CodeDeps,
} from "../../receive/receiveCode"
import type { ContactRequest } from "../contacts/contactPay"
import type { CodeWrite } from "./receiveCodeTask"
import {
  RECEIVE_SCREEN,
  codeFormKey,
  receiveScreenTransition,
  type ReceiveScreenEvent,
  type ReceiveScreenState,
} from "./receiveTransition"
import { ethereumPayment, watchRequestPayment, type PaidCode } from "./watchRequestPayment"

const SETTLE_MS = 800

export interface ReceiveInputs {
  contacts: readonly ContactRow[]
  openRequests: () => void
}

export type ReceiveDemo = (tag: string) => Promise<{ deps: CodeDeps; payment?: PaidCode }>

export type ReceiveSession = Pick<
  Session,
  "receiveCode" | "transfers" | "sipaDeposits" | "requests" | "wake"
> & {
  sipaPipeline: Pick<NonNullable<Session["sipaPipeline"]>, "observedAt"> | null
  identity: ReadonlyStore<IdentityView>
  page: { platform: { telemetry: Pick<WalletPlatform["telemetry"], "event"> } }
}

export interface ReceiveView extends ReceiveScreenState {
  code?: ReceiveCode
  updating: boolean
}

export interface ReceiveFlow {
  state: ReadonlyStore<ReceiveView>
  setAmount(value: string): void
  setNote(value: string): void
  showCode(): void
  requestContact(tag: string): Promise<void>
  handOut(requestId: string): void
  start(signal: AbortSignal): void
}

export type RequestContact = (args: ContactRequest, signal: AbortSignal) => Promise<void>

const formAmount = (amount: string) => (amount.trim() ? parseRequestAmount(amount) : 0)

export function openReceiveFlow(
  {
    session,
    demo,
    request,
    from,
  }: {
    session: ReceiveSession
    demo?: ReceiveDemo
    request: RequestContact
    from?: Pick<ReceiveScreenState, "amount" | "note">
  },
  latest: () => ReceiveInputs,
): ReceiveFlow {
  const work = session.receiveCode
  if (!work) throw new WalletError("wallet.notReady", "no account session")
  const { visits } = work
  const screen = memoryStore<ReceiveScreenState>(
    from ? { ...RECEIVE_SCREEN, amount: from.amount, note: from.note } : RECEIVE_SCREEN,
  )
  const dispatch = (event: ReceiveScreenEvent) =>
    screen.set(receiveScreenTransition(screen.get(), event))
  let standIn: CodeDeps | undefined
  let current: AbortSignal | undefined
  const codeDeps = (signal: AbortSignal) =>
    standIn ? Promise.resolve(standIn) : work.ready(signal)
  const write = async (change: CodeWrite, signal: AbortSignal) => {
    const deps = await codeDeps(signal)
    if (!deps) throw new WalletError("wallet.notReady", "no code deps")
    return work.write(deps, change, signal)
  }
  const typed = derived([screen.readonly, visits.visit], (s, v) => {
    const amount = formAmount(s.amount)
    return v.code && amount !== null ? codeFormKey(amount ? String(amount) : "", s.note) : undefined
  })
  const submit = (key: string | undefined, signal: AbortSignal) => {
    if (key === undefined || key === screen.get().applied) return
    dispatch({ type: "submit", key })
    const { amount, note } = screen.get()
    const parsed = formAmount(amount)
    const form = { amountInput: parsed ? String(parsed) : "", noteInput: note }
    void write((deps, now) => setCodeAmount(deps, form, now), signal).then(
      () => dispatch({ type: "submitted" }),
      () => dispatch({ type: "submitFailed" }),
    )
  }
  const clearAmount = async () => {
    if (!current) return
    const deps = await codeDeps(current)
    if (deps) await work.write(deps, clearCode, current)
  }
  const paid = (code: ReceiveCode, found: Omit<PaidCode, "hadAddress">) => {
    visits.apply({ type: "paid", visit: visits.visit.get().id, requestId: code.requestId })
    dispatch({ type: "paid", payment: { ...found, hadAddress: !!code.address } })
    void session.wake(work.task)
  }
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
    state: derived([screen.readonly, visits.visit], (s, v): ReceiveView => {
      const amount = formAmount(s.amount)
      const updating =
        !!v.code &&
        amount !== null &&
        !s.failed &&
        codeFormKey(amount ? String(amount) : "", s.note) !==
          codeFormKey(codeAmountInput(v.code), v.code.note ?? "")
      return { ...s, code: v.code, updating }
    }),
    setAmount: (value) => dispatch({ type: "amount", value: normalizeAmountInput(value) }),
    setNote: (value) => dispatch({ type: "note", value }),
    handOut(requestId) {
      void bestEffort(
        "storage.unavailable",
        write((deps) => listCode(deps, requestId), new AbortController().signal),
      )
    },
    async requestContact(tag) {
      const signal = current
      const { amount, note } = screen.get()
      const parsed = parseRequestAmount(amount)
      dispatch({ type: "requesting", tag })
      try {
        const requesterTag = session.identity.get().value?.handle
        if (!requesterTag) throw new WalletError("contact.unavailable", "no requester tag")
        if (!parsed) throw new WalletError("request.invalidAmount", amount)
        if (!signal) throw new WalletError("aborted", "the receive screen has not shown")
        const args = {
          tag,
          requesterTag,
          amountDisplay: String(parsed),
          note: note.trim() || undefined,
        }
        await request(args, signal)
      } catch (e) {
        dispatch(
          e instanceof WalletError && e.code === "contact.notUpgraded"
            ? { type: "requestRefused", tag }
            : {
                type: "requestFailed",
                failure: e instanceof WalletError ? { code: e.code, data: e.data } : {},
              },
        )
        return
      }
      session.page.platform.telemetry.event("request_created", {
        source: "contact",
        amount_bucket: typedAmountBucket(amount),
      })
      await bestEffort("unknown", clearAmount())
      if (!signal.aborted) latest().openRequests()
    },
    showCode() {
      dispatch({ type: "receiptSeen" })
      visits.apply({ type: "receiptSeen", visit: visits.visit.get().id })
    },
    start(signal) {
      current = signal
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
      const submitSettled = () => {
        const { key } = settled.get()
        if (key === typed.get()) submit(key, signal)
      }
      let demoed = false
      const runDemo = () => {
        const tag = session.identity.get().value?.handle
        if (!demo || demoed || !tag) return
        demoed = true
        void bestEffort(
          "unknown",
          demo(tag).then(({ deps, payment }) => {
            if (signal.aborted) return
            standIn = deps
            if (payment) dispatch({ type: "paid", payment })
            return write(openCode, signal)
          }),
        )
      }
      const stops = [
        visits.visit.subscribe(follow),
        screen.subscribe(follow),
        settled.subscribe(submitSettled),
        typed.subscribe(submitSettled),
        ...(demo ? [session.identity.subscribe(runDemo)] : []),
        () => unwatch(),
      ]
      signal.addEventListener("abort", () => stops.forEach((stop) => stop()))
      follow()
      runDemo()
    },
  }
}
