/**
 * Paying a split share the account was tagged in, from the bell or from Activity: one send to the
 * requester that carries the request's id, so their split reads the share paid. What only the web
 * has reaches the flow from the latest render: the share as the requests read it, the proving
 * report and the sheet's close.
 */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  accountKitOf,
  amountBucket,
  lapTimer,
  memoryStore,
  requestAmountBucket,
  TxInFlightError,
  WalletError,
  type Page,
  type PaymentRequest,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { failureCode } from "../../failureCode"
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
  ): Promise<{ txHash?: string }>
  /** The wallet token's logo and price, which a send's row keeps. */
  walletAsset: WalletAsset
  /** Where the flow's events go, and how it tells a closed passkey prompt. */
  platform: Pick<WalletPlatform, "telemetry" | "passkey">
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

/** What the flow reads from the latest render. */
export interface SharePayInputs {
  share: PaymentRequest
  outcome: ProvingOutcome
  /** Closes the sheet. A send already sent runs on, and the bell carries it. */
  close(): void
}

export function openSharePayFlow(deps: SharePayDeps, latest: () => SharePayInputs) {
  const { telemetry, passkey } = deps.platform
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
      const { share } = latest()
      fireRequestOpened(telemetry, "contact", share.id, requestAmountBucket(share.amount))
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
      const { share, outcome } = latest()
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
        await deps.pay(
          {
            mode: "send",
            tag: share.contactTag,
            senderTag,
            amountDisplay: formatUnits(atomic, decimals),
            note: share.note,
            request: { id: share.id },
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
        telemetry.event("send_submitted", {
          duration_ms: elapsed(),
          amount_bucket: amountBucket(atomic, decimals),
          fulfills_request: true,
        })
        telemetry.event("request_paid", {
          source: "contact",
          amount_bucket: requestAmountBucket(share.amount),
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
        telemetry.event("action_failed", { action: "contact:send", code: failureCode(e) })
        dispatch({ type: "failed", error: e })
      }
    },
  }
}

export type SharePayFlow = ReturnType<typeof openSharePayFlow>
