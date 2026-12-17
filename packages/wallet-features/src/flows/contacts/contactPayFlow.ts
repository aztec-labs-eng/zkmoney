/**
 * The contact pay screen's flow: it finds the person the route names, leaves when they can't be
 * paid yet, and sends or asks. What only the web has reaches it from the latest render: the router,
 * the typed amount and note, and the proving report.
 */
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

/** A sent request's success beat, before the chat takes over. */
const SENT_BEAT_MS = 1500

/** What a send or a request takes, beyond the session it runs in. */
export type ContactPayArgs = Parameters<typeof runContactPay>[0] extends infer A
  ? A extends unknown
    ? Omit<A, "session">
    : never
  : never

export interface ContactPayDeps {
  route: ContactPayRoute
  /** The contact book's entries. */
  book(): Promise<readonly Contact[]>
  /** The unsaved contact a route names, or null when it names nobody else's registered tag. */
  lookUp(idOrTag: string): Promise<Contact | null>
  /** Whether `tag` has upgraded off a retired rollup. */
  upgraded(tag: string): Promise<boolean>
  /**
   * Settles once the wallet, account, token and contract services are ready. Rejects when `signal`
   * aborts.
   */
  ready(signal?: AbortSignal): Promise<unknown>
  /** The signed-in user's tag. */
  self(): string | undefined
  /** Sends or requests. A send that landed without saving the contact it was asked to says so. */
  pay(
    args: ContactPayArgs,
    onStage: (stage: PayStage) => void,
  ): Promise<{ txHash?: string; contactUnsaved?: boolean }>
  /** The wallet token's logo, which a send's row keeps. */
  walletAsset: WalletAsset
  /** Where the flow's events and failures go, and how it tells a closed passkey prompt. */
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "passkey">
  /** The page's clock, which the success beat waits on. */
  clock: Pick<Page, "now" | "seconds">
}

/** The session a contact pay screen runs in: a contact pay's, with the page's tag reads. */
export type ContactPayScreenSession = ContactSession & {
  page: { chain: { tagResolution(tag: string): QueryEntry<RegistryTagResolution> } }
  reads: { transfers: ReadonlyStore<RecordSet<Transaction>> }
}

/** The flow's services from the session it runs in. */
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

/** What the flow reads from the latest render. */
export interface ContactPayInputs {
  /** The amount as typed. */
  amount: string
  note: string
  outcome: ProvingOutcome
  navigate: Navigate & ((delta: -1) => void)
  /**
   * Past the hand-off: where the send's status shows. The chat it was sent from shows it in its
   * bubble; otherwise the Wallet's running row does.
   */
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
  /** Cancel is honored only before proving starts; the sponsored rail can't abort a proof. */
  let cancelled = false
  /** Past the hand-off the send outlives the screen: a failure no longer shows here. */
  let left = false

  /** Back to the contact detail it came from, or to where the person's page is. */
  const leaveTo = (to: string) => {
    const { navigate } = latest()
    if (route.from === "detail") navigate(-1)
    else navigate(to, { replace: true })
  }
  /** Finishing replaces the flow, so the next back reaches the true origin. */
  const finish = () => leaveTo(s().entry ? `/contacts/${route.idOrTag}` : "/activity")

  const lookUp = async (): Promise<Contact | null> => {
    const found = findContactEntry(await deps.book(), route.idOrTag)
    // A fulfilling send pays the request's tag: it needs no unsaved lookup.
    return found ?? (route.request ? null : await deps.lookUp(route.idOrTag))
  }
  /**
   * A failed read leaves its code in place of the person. A fulfilling send pays the request's tag,
   * so there a failed read is logged under its code and finds nobody.
   */
  const find = async (): Promise<ContactPayEvent> => {
    if (route.request)
      return { type: "found", entry: (await bestEffort("contact.unavailable", lookUp())) ?? null }
    try {
      return { type: "found", entry: await lookUp() }
    } catch {
      return { type: "lookupFailed", code: "contact.unavailable" }
    }
  }

  /**
   * A recipient still on a retired rollup can't be paid or asked. Found before the amount is typed,
   * the screen leaves, and their chat keeps the history and says why.
   */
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

  /** The funnel's top: a fulfilling send is the payer opening a request; a plain send starts here. */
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
      // Plain sends only: a fulfilling send belongs to the request funnel, and letting it enter the
      // contact-send funnel mid-way would fabricate step-2/3 conversions with no step 1.
      if (isSend && !route.request) telemetry.event("send_amount_confirmed")
      dispatch({ type: "confirm" })
    },

    toAmount() {
      dispatch({ type: "amount" })
    },

    /** A plain send has no review: Send money asks for the passkey straight from the amount. */
    sendNow() {
      if (!route.request) telemetry.event("send_amount_confirmed")
      return this.submit()
    },

    /** Offered while the send resolves the recipient: it stops before proving starts. */
    cancel() {
      cancelled = true
    },

    /** Past the hand-off the send outlives this screen: its operation's row reports the end. */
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
      // Range only — never the exact amount or tag.
      const fireSendSubmitted = (props: { duration_ms: number } | { in_flight: true }) =>
        telemetry.event("send_submitted", {
          ...props,
          amount_bucket: typedAmountBucket(amount),
          // Lets the contact-send funnel exclude fulfilling sends (they enter via request_opened,
          // not send_contact_selected) while volume counts keep every send.
          fulfills_request: !!route.request,
        })
      try {
        const tag = contactPayTarget(s(), route)
        // Behind WalletGate, which already applied the stricter onboarded-identity read.
        const senderTag = deps.self()
        if (!tag || !senderTag) throw new WalletError("contact.unavailable")
        if (!signal) throw new WalletError("aborted", "the contact pay screen has not shown")
        // The confirm CTA gates on the services' status, and one rebuilding since is waited for.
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
            // Only here. `submitting` lands after the send has mined, and cancelling there would
            // leave the row pending and skip the request it fulfilled.
            if (stage === "proving" && cancelled) throw cancellation
            outcome.updateStage(stage)
            dispatch({ type: "staged", stage })
          },
        )
        outcome.finish()
        // sendToContact waits for the mine, so duration spans confirm → mine; the per-phase
        // split rides tx_timing (flow "send").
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
        // The screen going drops the beat.
        if (!shown || shown.aborted) return
        const { clock } = deps
        void clockPasses(clock.seconds, clock.now() + SENT_BEAT_MS, shown).then(
          (passed) => passed && finish(),
        )
      } catch (e) {
        // The screen went while a service rebuilt: nothing was sent.
        const gone = signal?.aborted === true && e instanceof WalletError && e.code === "aborted"
        if (e === cancellation || passkey.isCancelled(e) || gone) {
          outcome.cancel()
          dispatch({ type: "cancelled" })
          return
        }
        // Reached the node, outcome unknown: the chain settles the operation. No error modal —
        // there is no error to report yet.
        if (e instanceof TxInFlightError) {
          outcome.finish()
          fireSendSubmitted({ in_flight: true })
          return
        }
        outcome.finish()
        // Nothing was sent and nothing failed: the sheet shows the hint.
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
