import {
  accountContacts,
  accountKitOf,
  bestEffort,
  clockPasses,
  lapTimer,
  memoryStore,
  typedAmountBucket,
  TxInFlightError,
  WalletError,
  type Contact,
  type Navigate,
  type Page,
  type QueryEntry,
  type ReadonlyStore,
  type RecordSet,
  type RegistryTagResolution,
  type Transaction,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import { findContactEntry } from "../../contacts/contactsView"
import { fireRequestOpened } from "../requestOpened"
import type { ProvingOutcome } from "../../operations/provingOutcome"
import {
  recipientUpgraded,
  runContactPay,
  type ContactSession,
  type PayStage,
  type WalletAsset,
} from "./contactPay"
import {
  contactPaySavesPayee,
  contactPayStart,
  contactPayTarget,
  contactPayTransition,
  contactPayUpgraded,
  type ContactPayEvent,
  type ContactPayRoute,
  type ContactPayState,
} from "./contactPayTransition"
import { lookUpUnsavedContact } from "./unsavedContact"

const SENT_BEAT_MS = 1500

export type ContactPayArgs = Parameters<typeof runContactPay>[0] extends infer A
  ? A extends unknown
    ? Omit<A, "session">
    : never
  : never

export interface ContactPayDeps {
  route: ContactPayRoute
  book(): Promise<readonly Contact[]>
  lookUp(idOrTag: string): Promise<Contact | null>
  upgraded(tag: string): Promise<boolean>
  ready(signal?: AbortSignal): Promise<unknown>
  self(): string | undefined
  pay(
    args: ContactPayArgs,
    onStage: (stage: PayStage) => void,
  ): Promise<{ txHash?: string; contactUnsaved?: boolean }>
  walletAsset: WalletAsset
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "passkey">
  clock: Pick<Page, "now" | "seconds">
}

export type ContactPayScreenSession = ContactSession & {
  page: { chain: { tagResolution(tag: string): QueryEntry<RegistryTagResolution> } }
  reads: { transfers: ReadonlyStore<RecordSet<Transaction>> }
}

export function contactPayFlowDeps(
  session: ContactPayScreenSession,
  route: ContactPayRoute,
  walletAsset: WalletAsset,
): ContactPayDeps {
  return {
    route,
    book: () => accountContacts(session).all(),
    lookUp: (idOrTag) =>
      lookUpUnsavedContact(session, idOrTag, session.identity.get().value?.handle),
    upgraded: (tag) => recipientUpgraded(session, tag),
    ready: (signal) => accountKitOf(session, signal),
    self: () => session.identity.get().value?.handle,
    pay: (args, onStage) => runContactPay({ ...args, session }, onStage),
    walletAsset,
    platform: session.page.platform,
    clock: session.page,
  }
}

export interface ContactPayInputs {
  amount: string
  note: string
  outcome: ProvingOutcome
  navigate: Navigate & ((delta: -1) => void)
  toStatus: () => void
}

export function openContactPayFlow(deps: ContactPayDeps, latest: () => ContactPayInputs) {
  const { route } = deps
  const { telemetry, errors, passkey } = deps.platform
  const state = memoryStore<ContactPayState>(contactPayStart(route))
  const s = () => state.get()
  const dispatch = (event: ContactPayEvent) => state.set(contactPayTransition(s(), event))
  const isSend = route.mode === "send"
  const requestSource = route.request?.standing ? "pay_page" : route.request?.source ?? "contact"
  let shown: AbortSignal | undefined
  let opened = false
  let cancelled = false
  let left = false

  const leaveTo = (to: string) => {
    const { navigate } = latest()
    if (route.from === "detail") navigate(-1)
    else navigate(to, { replace: true })
  }
  const finish = () => leaveTo(s().entry ? `/contacts/${route.idOrTag}` : "/activity")

  const lookUp = async (): Promise<Contact | null> => {
    const found = findContactEntry(await deps.book(), route.idOrTag)
    return found ?? (route.request ? null : await deps.lookUp(route.idOrTag))
  }
  const find = async (): Promise<ContactPayEvent> => {
    if (route.request)
      return { type: "found", entry: (await bestEffort("contact.unavailable", lookUp())) ?? null }
    try {
      return { type: "found", entry: await lookUp() }
    } catch {
      return { type: "lookupFailed", code: "contact.unavailable" }
    }
  }

  const check = async (tag: string | undefined, signal: AbortSignal) => {
    if (!tag || s().upgrades.has(tag)) return
    const upgraded = await deps.upgraded(tag)
    if (signal.aborted) return
    dispatch({ type: "upgrade", tag, upgraded })
    if (contactPayUpgraded(s(), route) === false) leaveTo(`/contacts/${route.idOrTag}`)
  }

  const open = async (signal: AbortSignal) => {
    const first = contactPayTarget(s(), route)
    const checking = check(first, signal)
    if (s().entry === undefined && !s().lookupFailure) {
      const found = await find()
      if (signal.aborted) return
      dispatch(found)
    }
    const target = contactPayTarget(s(), route)
    await Promise.all([checking, target === first ? undefined : check(target, signal)])
  }

  const report = () => {
    const { request } = route
    if (request) {
      fireRequestOpened(telemetry, requestSource, request.id, typedAmountBucket(request.amount), {
        tag: request.tag,
      })
    } else if (isSend) {
      telemetry.event("send_contact_selected")
    }
  }

  return {
    route,
    state: state.readonly,
    start(signal: AbortSignal) {
      shown = signal
      if (!opened) {
        opened = true
        report()
      }
      void open(signal)
    },

    toConfirm() {
      if (isSend && !route.request) telemetry.event("send_amount_confirmed")
      dispatch({ type: "confirm" })
    },

    toAmount() {
      dispatch({ type: "amount" })
    },

    sendNow() {
      if (!route.request) telemetry.event("send_amount_confirmed")
      return this.submit()
    },

    cancel() {
      cancelled = true
    },

    leave() {
      left = true
      latest().outcome.finish()
      latest().toStatus()
    },

    async submit() {
      const { amount, note, outcome } = latest()
      const signal = shown
      if (s().failedOnce) telemetry.event("retry_clicked", { flow: isSend ? "send" : "request" })
      if (isSend) outcome.start("resolving")
      dispatch({ type: "working" })
      const cancellation = new WalletError("aborted", "Cancelled")
      cancelled = false
      const elapsed = lapTimer(deps.clock.now)
      const fireSendSubmitted = (props: { duration_ms: number } | { in_flight: true }) =>
        telemetry.event("send_submitted", {
          ...props,
          amount_bucket: typedAmountBucket(amount),
          fulfills_request: !!route.request,
        })
      try {
        const tag = contactPayTarget(s(), route)
        const senderTag = deps.self()
        if (!tag || !senderTag) throw new WalletError("contact.unavailable")
        if (!signal) throw new WalletError("aborted", "the contact pay screen has not shown")
        await deps.ready(signal)
        const typed = { tag, senderTag, amountDisplay: amount, note: note.trim() || undefined }
        const result = await deps.pay(
          isSend
            ? {
                mode: "send",
                ...typed,
                request: route.request,
                saveUnsavedRequester: contactPaySavesPayee(s(), route),
                walletAsset: deps.walletAsset,
              }
            : { mode: "request", ...typed, signal },
          (stage) => {
            if (stage === "proving" && cancelled) throw cancellation
            outcome.updateStage(stage)
            dispatch({ type: "staged", stage })
          },
        )
        outcome.finish()
        if (result.txHash) {
          fireSendSubmitted({ duration_ms: elapsed() })
          if (route.request) {
            telemetry.event("request_paid", {
              source: requestSource,
              amount_bucket: typedAmountBucket(amount),
            })
          }
        }
        if (result.contactUnsaved) errors.report(new WalletError("contact.unsaved"), "contact:save")
        if (isSend) return
        telemetry.event("request_created", {
          source: "contact",
          amount_bucket: typedAmountBucket(amount),
        })
        dispatch({ type: "sent" })
        if (!shown || shown.aborted) return
        const { clock } = deps
        void clockPasses(clock.seconds, clock.now() + SENT_BEAT_MS, shown).then(
          (passed) => passed && finish(),
        )
      } catch (e) {
        const gone = signal?.aborted === true && e instanceof WalletError && e.code === "aborted"
        if (e === cancellation || passkey.isCancelled(e) || gone) {
          outcome.cancel()
          dispatch({ type: "cancelled" })
          return
        }
        if (e instanceof TxInFlightError) {
          outcome.finish()
          fireSendSubmitted({ in_flight: true })
          return
        }
        outcome.finish()
        if (e instanceof WalletError && e.code === "contact.notUpgraded") {
          dispatch({ type: "refused" })
          return
        }
        const context = isSend ? "contact:send" : "contact:request"
        actionFailed(telemetry.event, context, e)
        if (left) return
        errors.report(e, context)
        dispatch({ type: "failed" })
      }
    },
  }
}

export type ContactPayFlow = ReturnType<typeof openContactPayFlow>
