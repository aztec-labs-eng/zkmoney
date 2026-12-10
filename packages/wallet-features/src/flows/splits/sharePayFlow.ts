/**
 * Paying a split share in one send to the requester that carries the share's request id, so their
 * split reads it paid: a share the account was tagged in, from the bell or from Activity, or a share
 * a signed-in payer opened from the split's link. What only the web has reaches the flow from the
 * latest render: the share, the link it came from, the proving report and the sheet's close.
 */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  accountKitOf,
  amountBucket,
  lapTimer,
  memoryStore,
  normalizeTag,
  TxInFlightError,
  WalletError,
  type Page,
  type PaymentRequest,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import type { ProvingOutcome } from "../../operations/provingOutcome"
import { fireRequestOpened } from "../requestOpened"
import {
  runContactPay,
  type ContactSession,
  type PayStage,
  type WalletAsset,
} from "../contacts/contactPay"
import type { ContactPayArgs } from "../contacts/contactPayFlow"
import { sharePayTransition, type SharePay, type SharePayEvent } from "./sharePayTransition"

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
  /** The wallet token's logo and price, which a send's row keeps. */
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
    walletAsset,
    platform: session.page.platform,
    clock: session.page,
  }
}

/** A share as the flow pays it: a request the account holds, or a share on a split's link. */
export type PayableShare = Pick<
  PaymentRequest,
  "id" | "contactTag" | "note" | "amountAtomic" | "tokenDecimals"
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
  /** Paying the link share adds its requester to the contacts, as the sheet says. */
  savesRequester?: boolean
  outcome: ProvingOutcome
  /** Closes the sheet. A send already sent runs on, and the bell carries it. */
  close(): void
}

/** The share's request bucket, as `requestAmountBucket` reads its dollars. */
function shareBucket(share: PayableShare): string {
  const atomic = BigInt(share.amountAtomic ?? 0)
  return atomic > 0n ? amountBucket(atomic, share.tokenDecimals ?? DEFAULT_DECIMALS) : "any"
}

export function openSharePayFlow(deps: SharePayDeps, latest: () => SharePayInputs) {
  const { telemetry, errors, passkey } = deps.platform
  const state = memoryStore<SharePay>({ phase: "idle" })
  const dispatch = (event: SharePayEvent) => state.set(sharePayTransition(state.get(), event))
  let shown: AbortSignal | undefined
  let opened = false
  /** Honored only before proving starts; the sponsored rail can't abort a proof. */
  let cancelled = false

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      shown = signal
      if (opened) return
      opened = true
      const { share, link } = latest()
      fireRequestOpened(telemetry, link ? "link" : "contact", share.id, shareBucket(share), {
        split: true,
      })
    },

    /** Offered while the send resolves the requester: it stops before proving starts. */
    cancel() {
      cancelled = true
    },

    /** The send outlives the sheet: its operation's row reports the end. */
    leave() {
      const { outcome, close } = latest()
      outcome.finish()
      close()
    },

    async pay() {
      const { share, link, savesRequester, outcome } = latest()
      const signal = shown
      outcome.start("resolving")
      dispatch({ type: "pay" })
      cancelled = false
      const cancellation = new WalletError("aborted", "Cancelled")
      const elapsed = lapTimer(deps.clock.now)
      const decimals = share.tokenDecimals ?? DEFAULT_DECIMALS
      const atomic = BigInt(share.amountAtomic ?? 0)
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
            ...(link && savesRequester && { saveUnsavedRequester: true }),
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
          split: true,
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
