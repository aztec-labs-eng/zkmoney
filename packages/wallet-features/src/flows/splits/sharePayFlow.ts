/**
 * Paying a split share in one send to the requester that carries the share's request id, so their
 * split reads it paid: a share the account was tagged in, from the bell or from Activity, or a share
 * a signed-in payer opened from the split's link. What only the web has reaches the flow from the
 * latest render: the share, the link it came from, the proving report and the sheet's close.
 */
import { formatUnits } from "viem"
import {
  accountKitOf,
  amountBucket,
  lapTimer,
  memoryStore,
  normalizeTag,
  requestAmountBucket,
  TxInFlightError,
  WalletError,
  type Page,
  type PaymentRequest,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { bestEffort } from "@obsidion/core/errors"
import { actionFailed } from "../../failureCode"
import type { ProvingOutcome } from "../../operations/provingOutcome"
import { fireRequestOpened } from "../requestOpened"
import type { Claim } from "../requests/requestLandingTransition"
import { reportPaidAnotherWay } from "../requests/requestReports"
import {
  runContactPay,
  type ContactSession,
  type PayStage,
  type WalletAsset,
} from "../contacts/contactPay"
import type { ContactPayArgs } from "../contacts/contactPayFlow"
import {
  sharePayTransition,
  shareRemindTransition,
  type SharePay,
  type SharePayEvent,
  type ShareRemind,
  type ShareRemindEvent,
} from "./sharePayTransition"

export interface SharePayDeps {
  /**
   * Settles once the wallet, account, token and contract services are ready. Rejects when `signal`
   * aborts.
   */
  ready(signal: AbortSignal): Promise<unknown>
  /** The signed-in user's tag. */
  self(): string | undefined
  pay(
    args: Extract<ContactPayArgs, { mode: "send" }>,
    onStage: (stage: PayStage) => void,
  ): Promise<{ txHash?: string; contactUnsaved?: boolean }>
  /**
   * Tells the requester again that the payer paid `share` by their way `method`, keeps the claim on
   * this device, and returns when it was said.
   */
  sayPaid(share: PayableShare, method: number, signal: AbortSignal): Promise<number>
  /** The wallet token's logo, which a send's row keeps. */
  walletAsset: WalletAsset
  /** Where the flow's events and errors go, and how it tells a closed passkey prompt. */
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "passkey">
  clock: Pick<Page, "now">
}

/** The flow's services from the session it runs in. */
export function sharePayFlowDeps(session: ContactSession, walletAsset: WalletAsset): SharePayDeps {
  return {
    ready: (signal) => accountKitOf(session, signal),
    self: () => session.identity.get().value?.handle,
    pay: (args, onStage) => runContactPay({ ...args, session }, onStage),
    async sayPaid(share, method, signal) {
      const { wallet } = await accountKitOf(session, signal)
      const report = { requestId: share.id, requesterTag: share.contactTag }
      await reportPaidAnotherWay(session.page, { ...report, networkId: wallet.networkId }, method)
      const at = session.page.now()
      await bestEffort("unknown", session.page.paidClaims.save({ requestId: share.id, method, at }))
      return at
    },
    walletAsset,
    platform: session.page.platform,
    clock: session.page,
  }
}

/** A request as the flow pays it: one the account holds, or one on a request's or split's link. */
export type PayableShare = Pick<
  PaymentRequest,
  "id" | "contactTag" | "note" | "amountAtomic" | "tokenDecimals" | "splitShare"
>

/**
 * A share opened from its split's link: the requester's address the link pins, which the send
 * checks the tag still names.
 */
export interface ShareLink {
  requesterPin?: string
}

/** What the flow reads from the latest render. */
export interface SharePayInputs {
  share: PayableShare
  /** Set for a share opened from its split's link. */
  link?: ShareLink
  /** This device said the payer paid it another way: the sheet opens on its paid page. */
  claim?: Claim
  /** Paying adds the requester to the contacts, as the sheet or the request before it says. */
  savesRequester?: boolean
  outcome: ProvingOutcome
  /** Closes the sheet. A send already sent runs on, and the bell carries it. */
  close(): void
  /** Past the hand-off: where the send's running row shows. */
  toWallet(): void
}

function shareBucket(share: PayableShare): string {
  return requestAmountBucket(BigInt(share.amountAtomic), share.tokenDecimals)
}

export function openSharePayFlow(deps: SharePayDeps, latest: () => SharePayInputs) {
  const { telemetry, errors, passkey } = deps.platform
  const state = memoryStore<SharePay>({ phase: "idle" })
  const dispatch = (event: SharePayEvent) => state.set(sharePayTransition(state.get(), event))
  const claimed = latest().claim
  const reminder = memoryStore<ShareRemind | undefined>(
    claimed && { at: claimed.at, report: { kind: "idle" } },
  )
  const remindWith = (event: ShareRemindEvent) => {
    const now = reminder.get()
    if (now) reminder.set(shareRemindTransition(now, event))
  }
  let shown: AbortSignal | undefined
  let opened = false
  /** Honored only before proving starts; the sponsored rail can't abort a proof. */
  let cancelled = false

  return {
    state: state.readonly,
    /** Set for a share this device said was paid another way. */
    reminder: reminder.readonly,
    /** Says again that the payer paid another way, for a requester who hasn't confirmed it. */
    remind() {
      const { share, claim } = latest()
      const signal = shown
      if (!claim || !signal || reminder.get()?.report.kind === "sending") return
      remindWith({ type: "reminding" })
      void deps.sayPaid(share, claim.method, signal).then(
        (at) => !signal.aborted && remindWith({ type: "reminded", at }),
        (error: unknown) => !signal.aborted && remindWith({ type: "remindFailed", error }),
      )
    },
    start(signal: AbortSignal) {
      shown = signal
      if (opened) return
      opened = true
      const { share, link } = latest()
      fireRequestOpened(telemetry, link ? "link" : "contact", share.id, shareBucket(share), {
        split: share.splitShare,
      })
    },

    /** Offered while the send resolves the requester: it stops before proving starts. */
    cancel() {
      cancelled = true
    },

    /** The send outlives the sheet: its operation's row reports the end. */
    leave() {
      const { outcome, close, toWallet } = latest()
      outcome.finish()
      close()
      toWallet()
    },

    async pay() {
      const { share, link, savesRequester, outcome } = latest()
      const signal = shown
      outcome.start("resolving")
      dispatch({ type: "pay" })
      cancelled = false
      const cancellation = new WalletError("aborted", "Cancelled")
      const elapsed = lapTimer(deps.clock.now)
      const decimals = share.tokenDecimals
      const atomic = BigInt(share.amountAtomic)
      try {
        const senderTag = deps.self()
        if (!senderTag) throw new WalletError("contact.unavailable")
        if (!signal) throw new WalletError("aborted", "the share's pay sheet has not shown")
        await deps.ready(signal)
        const result = await deps.pay(
          {
            mode: "send",
            tag: share.contactTag,
            senderTag,
            amountDisplay: formatUnits(atomic, decimals),
            note: share.note,
            request: link
              ? {
                  id: share.id,
                  source: "link",
                  ...(link.requesterPin && { requesterPin: link.requesterPin }),
                }
              : { id: share.id },
            ...(savesRequester && { saveUnsavedRequester: true }),
            walletAsset: deps.walletAsset,
          },
          (stage) => {
            // `submitting` lands after the send has mined: only proving can still stop it.
            if (stage === "proving" && cancelled) throw cancellation
            outcome.updateStage(stage)
            dispatch({ type: "staged", stage })
          },
        )
        outcome.finish()
        if (result.contactUnsaved) errors.report(new WalletError("contact.unsaved"), "contact:save")
        telemetry.event("send_submitted", {
          duration_ms: elapsed(),
          amount_bucket: amountBucket(atomic, decimals),
          fulfills_request: true,
        })
        telemetry.event("request_paid", {
          source: link ? "link" : "contact",
          amount_bucket: shareBucket(share),
          ...(share.splitShare && { split: true }),
        })
        dispatch({ type: "paid" })
      } catch (e) {
        // The sheet went while a service rebuilt: nothing was sent.
        const gone = signal?.aborted === true && e instanceof WalletError && e.code === "aborted"
        if (e === cancellation || passkey.isCancelled(e) || gone) {
          outcome.cancel()
          dispatch({ type: "cancelled" })
          return
        }
        outcome.finish()
        // Reached the node, outcome unknown: the chain settles the operation, and the bell has it.
        if (e instanceof TxInFlightError) return latest().close()
        actionFailed(telemetry.event, "contact:send", e)
        dispatch({ type: "failed", error: e })
      }
    },
  }
}

/**
 * Whether paying a share from its split's link adds its requester to the contacts: no contact the
 * user saved holds their tag, or the address the link pins. False while the contacts load or once
 * they fail to read, so the line never flashes and the payment saves only what the line says.
 */
export function linkShareSavesRequester(
  contacts: {
    records: readonly { tag?: string; address?: string; autoAdded?: boolean }[]
    loaded: boolean
    failed: boolean
  },
  tag: string,
  pin?: string,
): boolean {
  if (!contacts.loaded || contacts.failed) return false
  const requester = normalizeTag(tag)
  const pinned = pin?.toLowerCase()
  return !contacts.records.some(
    (c) =>
      !c.autoAdded &&
      ((c.tag !== undefined && normalizeTag(c.tag) === requester) ||
        (pinned !== undefined && !!c.address?.toLowerCase().startsWith(pinned))),
  )
}

export type SharePayFlow = ReturnType<typeof openSharePayFlow>
