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
  ready(signal: AbortSignal): Promise<unknown>
  self(): string | undefined
  pay(
    args: Extract<ContactPayArgs, { mode: "send" }>,
    onStage: (stage: PayStage) => void,
  ): Promise<{ txHash?: string; contactUnsaved?: boolean }>
  sayPaid(share: PayableShare, method: number, signal: AbortSignal): Promise<number>
  walletAsset: WalletAsset
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "passkey">
  clock: Pick<Page, "now">
}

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

export type PayableShare = Pick<
  PaymentRequest,
  "id" | "contactTag" | "note" | "amountAtomic" | "tokenDecimals" | "splitShare"
>

export interface ShareLink {
  requesterPin?: string
}

export interface SharePayInputs {
  share: PayableShare
  link?: ShareLink
  claim?: Claim
  savesRequester?: boolean
  outcome: ProvingOutcome
  close(): void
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
  let cancelled = false

  return {
    state: state.readonly,
    reminder: reminder.readonly,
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

    cancel() {
      cancelled = true
    },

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
        const gone = signal?.aborted === true && e instanceof WalletError && e.code === "aborted"
        if (e === cancellation || passkey.isCancelled(e) || gone) {
          outcome.cancel()
          dispatch({ type: "cancelled" })
          return
        }
        outcome.finish()
        if (e instanceof TxInFlightError) return latest().close()
        actionFailed(telemetry.event, "contact:send", e)
        dispatch({ type: "failed", error: e })
      }
    },
  }
}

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
