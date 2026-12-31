import type {
  ActivityItem,
  BusyWork,
  EngineAccount,
  EngineActivity,
  EngineFailure,
  EngineL1Wallet,
  OperationView,
  PaymentRun,
  PaymentRunningStep,
  RecordsView,
} from "@obsidion/mobile-engine/protocol"
import type { ActivityRowProps } from "@obsidion/mobile-ds"
import type { EngineStore, UnlockMethod } from "../engineClient/engineClient.ts"
import { figure } from "../activity/activity.ts"
import { copy as activityCopy } from "../activity/activity.copy.ts"
import { exactDollars, grouped, signed } from "../amount/amount.ts"
import { shownAmount, withGas, type Balance } from "../pay/pay.ts"
import { elapsed, rowTime } from "../time/time.ts"
import { shortAddress, l1WalletAt } from "../withdraw/withdraw.ts"
import { copy } from "./payment.copy.ts"

/** How long the payment notice says a send went before it goes. */
export const SENT_NOTE_MS = 4_000

/** How long Preparing runs before its sheet says so. */
export const SLOW_PREPARING_MS = 20_000

/**
 * How long after the node has a payment the payment notice stops waiting for its block, and says
 * so.
 */
export const INCLUDED_WAIT_MS = 5 * 60_000

/**
 * The payment the account runs, or the last it ran, from its request until its transaction is in a
 * block (internal-docs/mobile/README.md, "Paying and requesting"). A closed passkey sheet sends nothing and
 * leaves no payment.
 */
export type EnginePayment = {
  /** The request that pays: a send to a name, a withdrawal, a paylink, or a move to or from Savings. */
  kind: BusyWork
  /** Decimal text in whole tokens, as the request gave it, with a withdrawal's `gas` on top. */
  amount: string
  /** Whom a send pays, in its registered form without the @. */
  tag?: string
  /** The contact's request a send pays. */
  requestId?: string
  /** The account the request link a send pays was made for. */
  requesterPin?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
  /** The chain a withdrawal lands on beside Ethereum. */
  chainId?: number
  /** The part of `amount` that lands as ETH, in DAI base units. */
  gas?: string
  /** A paylink's address, once its flow names it. */
  url?: string
  /** A Savings move's direction: `in` adds to Savings, `out` moves to the wallet. */
  move?: "in" | "out"
  /** A Savings move's vault, which Try again moves through again. */
  vault?: string
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
  /** Its Operation, once it began. The feed lists it by this id until it holds the hash. */
  operationId?: string
  /**
   * How the phone checks its owner while the phone key, not the passkey, is asked for its
   * signature.
   */
  phoneKey?: UnlockMethod["kind"]
} & (
  | {
      step: PaymentRunningStep
      /**
       * Only in `preparing`: the sdk holds the payment until the last one's transaction is in a
       * block, for up to five minutes.
       */
      waitsForLast?: true
    }
  /** The Operation holds the transaction's hash. It is not in a block yet. */
  | { step: "sent"; txHash: string }
  /**
   * `inBlock` when the transaction is in a block. False once five minutes passed with its Operation
   * still open: the page still takes no payment until the Operation ends.
   */
  | { step: "settled"; txHash: string; inBlock: boolean }
  /** `during` is the step it failed in: a transaction the node dropped fails during `sent`. */
  | {
      step: "failed"
      during: PaymentRunningStep | "sent"
      failure: EngineFailure
      txHash?: string
    }
)

/**
 * The page's run's Operation: the first of the run's flow that began with it. A send the pay sheet
 * prepares next begins its own Operation after it, before any run of its own.
 */
const operationOfRun = (run: PaymentRun, operations: readonly OperationView[]) =>
  operations
    .filter((r) => r.flow === run.flow && r.startedAt >= run.startedAt)
    .sort((a, b) => a.startedAt - b.startedAt)[0]

/**
 * The payment from the page's run and its Operation: the run's steps until the Operation holds the
 * transaction, then the Operation's. `sentAt` is when the app first saw the Operation sent.
 * `unlockMethod` names the phone's check while the phone key asks.
 */
export function paymentOf(
  run: PaymentRun | undefined,
  operation: OperationView | undefined,
  sentAt: number,
  now: number,
  unlockMethod: () => UnlockMethod | undefined = () => undefined,
): EnginePayment | undefined {
  if (!run) return undefined
  const about = {
    kind: run.kind,
    amount: run.amount,
    ...(run.tag && { tag: run.tag }),
    ...(run.requestId && { requestId: run.requestId }),
    ...(run.requesterPin && { requesterPin: run.requesterPin }),
    ...(run.address && { address: run.address }),
    ...(run.chainId !== undefined && { chainId: run.chainId }),
    ...(run.gas && { gas: run.gas }),
    ...(run.url && { url: run.url }),
    ...(run.move && { move: run.move }),
    ...(run.vault && { vault: run.vault }),
    ...(operation && { operationId: operation.operationId }),
    ...(run.phoneKey && { phoneKey: unlockMethod()?.kind ?? "biometrics" }),
  }
  const txHash = operation?.txHash
  if (operation && operation.state !== "local" && txHash) {
    const since = operation.endedAt ?? sentAt
    if (operation.state === "settled")
      return { ...about, step: "settled", since, txHash, inBlock: true }
    if (operation.state === "failed")
      return {
        ...about,
        step: "failed",
        since,
        during: "sent",
        failure: { code: operation.failure?.code ?? "tx.failed" },
        txHash,
      }
    return now - sentAt >= INCLUDED_WAIT_MS
      ? { ...about, step: "settled", since: sentAt + INCLUDED_WAIT_MS, txHash, inBlock: false }
      : { ...about, step: "sent", since: sentAt, txHash }
  }
  if (run.failure)
    return { ...about, step: "failed", since: run.since, during: run.step, failure: run.failure }
  return {
    ...about,
    step: run.step,
    since: run.since,
    ...(run.waitsForLast && { waitsForLast: true }),
  }
}

/**
 * The payment as a Store, from the page's `paymentRun` and `operations`. It moves on by itself once
 * five minutes pass with no block.
 */
export function followPayment(
  run: EngineStore<PaymentRun | undefined>,
  operations: EngineStore<RecordsView<OperationView>>,
  now: () => number = Date.now,
  unlockMethod?: () => UnlockMethod | undefined,
): EngineStore<EnginePayment> {
  let current: EnginePayment | undefined
  let seen: { operationId: string; at: number } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  let stops: (() => void)[] = []
  /** The phone's check, read once for each run the phone key asks for, by when the run began. */
  let check: { run: number; method: UnlockMethod | undefined } | undefined
  const checkOf = (r: PaymentRun) => () => {
    if (check?.run !== r.startedAt) check = { run: r.startedAt, method: unlockMethod?.() }
    return check.method
  }
  const update = () => {
    const r = run.get()
    const operation = r && operationOfRun(r, operations.get()?.records ?? [])
    // An earlier page's payment waits from its proof, the nearest its Operation tells to the node's.
    if (operation && operation.state !== "local" && seen?.operationId !== operation.operationId)
      seen = { operationId: operation.operationId, at: r.restored ? r.since : now() }
    const next = paymentOf(r, operation, seen?.at ?? now(), now(), r && checkOf(r))
    clearTimeout(timer)
    if (next?.step === "sent") timer = setTimeout(update, next.since + INCLUDED_WAIT_MS - now())
    // The same object while nothing changed, for useSyncExternalStore.
    if (JSON.stringify(next) === JSON.stringify(current)) return
    current = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        stops = [run.subscribe(update), operations.subscribe(update)]
        update()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        for (const stop of stops) stop()
        clearTimeout(timer)
      }
    },
  }
}

/** A pay sheet's beat: the payment's step, or `landing` while the page holds it for the last one. */
export type SheetBeat = PaymentRunningStep | "landing"

/** How long a slow Preparing has run, `0:23`, from `since` to `now`; nothing while it is not slow. */
export function slowFor(beat: SheetBeat, since: number, now: number): string | undefined {
  return beat === "preparing" && now - since >= SLOW_PREPARING_MS ? elapsed(now - since) : undefined
}

/** `$25.00`: a payment's decimal text, as an activity row shows a figure. */
export function paymentFigure(amount: string): string {
  const [whole = "0", fraction = ""] = amount.split(".")
  return exactDollars(`${whole}${fraction}`, fraction.length)
}

/**
 * The payment the sheet asked the page for at `askedAt`: one whose step began since. Any payment
 * before it had ended, since the sheet asks for none while one runs.
 */
export const paymentSince = (payment: EnginePayment | undefined, askedAt: number) =>
  payment && payment.since >= askedAt ? payment : undefined

/** The step a payment stands at, or the one it failed in. */
export const reached = (payment: EnginePayment) =>
  payment.step === "failed" ? payment.during : payment.step

/**
 * Wallet carries the payment once the passkey has answered: a send's sheet closes then, and a
 * paylink's sheet shows its link and leaves the rest to Wallet once it closes.
 */
export function onWallet(payment: EnginePayment): boolean {
  const step = reached(payment)
  return step !== "preparing" && step !== "passkey"
}

/**
 * The link a paylink's sheet shows, from when the passkey has answered, as the web wallet does. The
 * create named it before the passkey asked, and it stays the same link once the node has it.
 */
export const shownLink = (payment: EnginePayment | undefined) =>
  payment?.kind === "createPaylink" && onWallet(payment) ? payment.url : undefined

/**
 * The page takes no payment until the last one's transaction is in a block, or the payment failed.
 * Once the page has said no block has it yet, it still watches it.
 */
export const holdsNext = (payment: EnginePayment | undefined) =>
  !!payment && payment.step !== "failed" && !(payment.step === "settled" && payment.inBlock)

/** A paylink's claim and its cancel bring money in. */
const bringsIn = (payment: EnginePayment) =>
  payment.kind === "claimPaylink" ||
  payment.kind === "cancelPaylink" ||
  (payment.kind === "moveSavings" && payment.move === "out")

/**
 * What the account can still pay: its balance, less the last payment while the page holds the next
 * one, since the balance moves only once that payment is in a block. A paylink's claim or cancel
 * takes nothing from it, and neither does an Invest withdrawal, which pays out of Invest.
 */
export function spendable(
  balance: Balance | undefined,
  last: EnginePayment | undefined,
): Balance | undefined {
  if (!balance || !last || bringsIn(last) || last.kind === "investWithdraw" || !holdsNext(last))
    return balance
  const [whole = "0", fraction = ""] = last.amount.split(".")
  const paid = BigInt(
    `${whole}${fraction.padEnd(balance.decimals, "0").slice(0, balance.decimals)}`,
  )
  const left = BigInt(balance.atomic) - paid
  return { ...balance, atomic: String(left > 0n ? left : 0n) }
}

/**
 * A payment the person confirmed, which `send` asks the page for once: when the last payment has
 * ended, and the app is in front, where the passkey can ask. When the last payment it waited on
 * failed, it holds until the person sends it anyway. Once cancelled, it never sends.
 */
export function queuePayment(send: () => void) {
  let state: "waiting" | "held" | "sendAnyway" | "gone" = "waiting"
  /** It saw the last payment run, so that payment's failure is news to the person. */
  let waited = false
  return {
    /**
     * Where the last payment stands, and whether the app is in front. Says whether the payment is
     * held because the last one failed while it waited.
     */
    hear(last: EnginePayment | undefined, inFront: boolean): boolean {
      if (state === "waiting" && holdsNext(last)) {
        waited = true
        return false
      }
      if (state === "waiting" && waited && last?.step === "failed") state = "held"
      if (state === "held") return true
      if (state === "gone" || !inFront) return false
      state = "gone"
      send()
      return false
    },
    /** Lets a held payment go, still only once the app is in front. */
    sendAnyway() {
      if (state === "held") state = "sendAnyway"
    },
    /** Stops the payment unless it has gone, and says whether it stopped it. */
    cancel() {
      const stopped = state !== "gone"
      state = "gone"
      return stopped
    },
  }
}

export type QueuedPayment = ReturnType<typeof queuePayment>

/**
 * The beat a payment's sheet shows while it waits: the step the payment stands at, or failed in,
 * which stays on Sending once the node has it, until the sheet shows what came of it. While the
 * sdk holds the payment for the last one's block, the sheet waits for the last payment.
 */
export function sheetBeat(payment: EnginePayment | undefined): SheetBeat {
  if (!payment) return "preparing"
  if (payment.step === "preparing" && payment.waitsForLast) return "landing"
  const step = reached(payment)
  return step === "sent" || step === "settled" ? "sending" : step
}

/**
 * A sheet's words for its beat. While the phone key asks, the passkey's beat names the phone's
 * check, the payment's `phoneKey`.
 */
export const beatWords = <B extends string>(
  words: Readonly<Record<B, string>>,
  beat: B,
  payment: EnginePayment | undefined,
): string =>
  beat === "passkey" && payment?.phoneKey ? copy.phoneKeyBeat[payment.phoneKey] : words[beat]

/** The node has the payment's transaction, so it may land whatever the page replied. */
export const atNode = (payment: EnginePayment) =>
  payment.step === "sent" ||
  payment.step === "settled" ||
  (payment.step === "failed" && payment.during === "sent")

/** Where a paylink stands once its sheet shows the link. */
export type LinkStanding =
  /** Unknown while the page went away before it replied, and the next has not said where it stands. */
  | { kind: "pending" | "confirmed" | "unknown" }
  /** It failed before the node had it, or the node dropped it, so its money stayed in the balance. */
  | { kind: "unsent"; failure: EngineFailure }

/**
 * A paylink's standing, from the payment that made it and the page's reply: pending until its
 * transaction is in a block, also past the five minutes after which the page still watches it.
 * Once the node has the transaction, a failed reply can't say nothing moved, so its Operation says
 * how it ends, as a cancel's does. Nor can a reply the page never gave (`wallet.lost`): the page
 * that loads next restores the payment. Until then the sheet follows the payment as it last saw it,
 * since a page that goes away empties its Stores.
 */
export function linkStanding({
  payment,
  last,
  failure,
  linked,
}: {
  payment: EnginePayment | undefined
  /** The payment as the sheet last saw it. */
  last: EnginePayment | undefined
  failure: EngineFailure | undefined
  /** The page replied with the link, which it does once the paylink is in a block. */
  linked: boolean
}): LinkStanding {
  if (!payment && linked) return { kind: "confirmed" }
  const followed = payment ?? last
  const link = followed?.kind === "createPaylink" ? followed : undefined
  if (link?.step === "failed") return { kind: "unsent", failure: link.failure }
  if (failure && !(link && atNode(link)))
    return failure.code === "wallet.lost" ? { kind: "unknown" } : { kind: "unsent", failure }
  if (!link) return { kind: "unknown" }
  return link.step === "settled" && link.inBlock ? { kind: "confirmed" } : { kind: "pending" }
}

/**
 * The payment's row in the page's activity, once listed: its Operation's row, the row its Operation
 * made, or its transaction's.
 */
export const listedItem = (payment: EnginePayment, activity: EngineActivity | undefined) =>
  activity?.items.find(
    (item) =>
      (payment.operationId !== undefined &&
        (item.id === payment.operationId || item.operationId === payment.operationId)) ||
      ("txHash" in payment && !!payment.txHash && item.tx?.hash === payment.txHash),
  )

/** Who and what a payment's words name. */
export interface PaymentAbout {
  /** `$25.00`. */
  amount: string
  /** The payee's tag, without its @. Absent for a withdrawal and a paylink. */
  tag?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
  /** A paylink's claim, which brings money in from `tag`, its sender. */
  claim?: true
  /**
   * A move to or from Savings, and its direction once the payment names it. `reached`: it failed
   * after the node had its burn, so its money may have moved.
   */
  move?: { direction?: "in" | "out"; reached?: true }
}

type Payee = Pick<EnginePayment, "amount" | "tag" | "address" | "chainId" | "gas" | "move">

/**
 * How the words name whom a payment pays: `@tag`, a saved wallet's name else a short address, or
 * nothing for a paylink.
 */
export const payeeOf = (
  { tag, address }: Pick<Payee, "tag" | "address">,
  l1Wallets?: readonly EngineL1Wallet[],
) => (tag ? `@${tag}` : address && (l1WalletAt(l1Wallets, address)?.name ?? shortAddress(address)))

const aboutOf = (payment: Payee & Pick<EnginePayment, "kind">): PaymentAbout => ({
  amount: shownAmount(payment.amount),
  ...(payment.tag && { tag: payment.tag }),
  ...(payment.address && { address: payment.address }),
  ...(payment.kind === "claimPaylink" && { claim: true }),
  ...(payment.kind === "moveSavings" && {
    move: payment.move ? { direction: payment.move } : {},
  }),
})

/** What the payment notice says of the payment the app carries, under each tab's balance. */
export type PaymentNotice = PaymentAbout &
  /** The page proves or sends. `paused` when the phone ended the app's background time on the way. */
  (| { kind: "running"; beat: "proving" | "sending"; paused: boolean }
    /** The node has the send, for a few seconds after. */
    | { kind: "sent" }
    /** The page stopped waiting for a block that never came. */
    | { kind: "unconfirmed" }
    /**
     * It failed once Wallet carried it. Its funds stayed where they were, unless a move's `reached`
     * says its money may have moved. `closed`: zk.money closed before it went out.
     */
    | { kind: "failed"; closed?: true }
    /** The person queued it, and a restart of the page or the app dropped it before it went. */
    | { kind: "dropped" }
  )

/**
 * The notice on an Invest withdrawal: only that it failed, or that no block has it yet. It reads
 * its row in Activity, which holds its figure in the asset's units, where the payment's would read
 * as dollars. None until the row says the same.
 */
function investNotice(
  payment: EnginePayment,
  row: ActivityItem | undefined,
): PaymentNotice | undefined {
  if (row?.kind !== "withdrawal") return undefined
  const about = { amount: figure(row), address: row.address }
  if (payment.step === "failed" && row.unsent)
    return { ...about, kind: "failed", ...(row.unsent === "closed" && { closed: true as const }) }
  return payment.step === "settled" && !payment.inBlock && row.pending
    ? { ...about, kind: "unconfirmed" }
    : undefined
}

/**
 * The payment notice on the payment the app carries, at `now`, or none: none for a paylink's
 * cancel, which its own sheet follows, none before the payment reaches Wallet, none from a few
 * seconds after the node has it, and none once it is in a block, by its Operation or by its row in
 * `activity`. A claim's money is in only once a block has it, so its notice runs until then and
 * says so for a few seconds after. An Invest withdrawal gets one only once it failed or waits
 * unconfirmed (`investNotice`). `paused` is the page's word that the phone ended the app's
 * background time while the payment ran.
 */
export function paymentNotice(
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  paused: boolean,
  now: number,
): PaymentNotice | undefined {
  if (!payment || payment.kind === "cancelPaylink" || !onWallet(payment)) return undefined
  if (payment.kind === "investWithdraw") return investNotice(payment, listedItem(payment, activity))
  const about = aboutOf(payment)
  const claim = payment.kind === "claimPaylink"
  switch (payment.step) {
    case "proving":
    case "sending":
      return { ...about, kind: "running", beat: payment.step, paused }
    case "sent":
      if (claim) return { ...about, kind: "running", beat: "sending", paused }
      // A paylink's sheet said it was ready.
      return payment.kind !== "createPaylink" && now - payment.since < SENT_NOTE_MS
        ? { ...about, kind: "sent" }
        : undefined
    case "settled":
      if (claim && payment.inBlock)
        return now - payment.since < SENT_NOTE_MS ? { ...about, kind: "sent" } : undefined
      // Activity lists the payment from its confirm, as pending until its block.
      return payment.inBlock || listedItem(payment, activity)?.pending === false
        ? undefined
        : { ...about, kind: "unconfirmed" }
    case "failed":
      return {
        ...about,
        kind: "failed",
        ...(payment.failure.code === "tx.interrupted" && { closed: true as const }),
        ...(about.move && atNode(payment) && { move: { ...about.move, reached: true as const } }),
      }
    default:
      return undefined
  }
}

/**
 * When a "sent" notice ends, or none when the notice does not depend on the clock. Matches
 * `paymentNotice` so views schedule no timer for paylinks, in-flight claims, or unconfirmed runs.
 */
export function noticeUntil(payment: EnginePayment | undefined): number | undefined {
  // Their own sheets say these were sent, not a notice.
  if (!payment || payment.kind === "cancelPaylink" || payment.kind === "investWithdraw")
    return undefined
  const timed =
    (payment.step === "sent" &&
      payment.kind !== "claimPaylink" &&
      payment.kind !== "createPaylink") ||
    (payment.kind === "claimPaylink" && payment.step === "settled" && payment.inBlock)
  return timed ? payment.since + SENT_NOTE_MS : undefined
}

/**
 * The stable identity of a payment's outcome notice (`sent` or `failed`), shared by haptics and
 * VoiceOver so each outcome plays and speaks once even if its words change later.
 */
function outcomeKey(
  payment: EnginePayment | undefined,
  notice: PaymentNotice | undefined,
): string | undefined {
  if (!payment || (notice?.kind !== "sent" && notice?.kind !== "failed")) return undefined
  return `${notice.kind}:${runId(payment)}`
}

const runId = (payment: EnginePayment) => payment.operationId ?? `${payment.kind}@${payment.since}`

/** The failed payment's key: Wallet's tile on it goes once the person leaves its outcome. */
export const failedKey = (payment: EnginePayment | undefined) =>
  payment?.step === "failed" ? `failed:${runId(payment)}` : undefined

/**
 * The withdraw sheet says how the Invest withdrawal it asked for at `askedAt` ended, so no tile and
 * no `PaymentVoice` do: while the sheet is up, and after the person left that failure there.
 */
export const toldOnSheet = (
  payment: EnginePayment | undefined,
  askedAt: number | undefined,
  seen: ReadonlySet<string>,
) =>
  payment?.kind === "investWithdraw" &&
  ((askedAt !== undefined && !!paymentSince(payment, askedAt)) ||
    seen.has(failedKey(payment) ?? ""))

/**
 * The haptic the payment notice plays as it turns to a payment's outcome: success once the node has
 * it, failure once it failed. Its key names the outcome and the payment, so each plays once.
 */
export function noticeHaptic(
  payment: EnginePayment | undefined,
  notice: PaymentNotice | undefined,
): { key: string; haptic: "success" | "failure" } | undefined {
  const key = outcomeKey(payment, notice)
  if (!key || (notice?.kind !== "sent" && notice?.kind !== "failed")) return undefined
  return { key, haptic: notice.kind === "sent" ? "success" : "failure" }
}

/**
 * The key of a payment outcome VoiceOver speaks (`sent` or `failed`), keyed on the payment itself
 * rather than formatted wallet names.
 */
export function noticeVoiceKey(
  payment: EnginePayment | undefined,
  notice: PaymentNotice | undefined,
): string | undefined {
  return outcomeKey(payment, notice)
}

/** The key of a dropped payment VoiceOver speaks, independent of saved wallet names. */
export function droppedVoiceKey(dropped: EngineAccount["dropped"]): string | undefined {
  if (!dropped) return undefined
  return `dropped:${dropped.kind}:${dropped.amount}:${dropped.tag ?? dropped.address ?? ""}:${
    dropped.requestId ?? ""
  }`
}

/**
 * Tracks what one mounted `PaymentVoice` has already spoken: returns true once for each new key,
 * including the key present at mount, and resets once the key clears.
 */
export function hearOnce() {
  let last: string | undefined
  return (key: string | undefined): boolean => {
    if (key === undefined) {
      last = undefined
      return false
    }
    if (key === last) return false
    last = key
    return true
  }
}

/**
 * Where Try again on the payment notice opens the pay sheet: to the same payee, with the same
 * amount. A send that paid a contact's request, or a request link, pays that request again, for the
 * amount it sent, and a request link's is checked against the account it was made for again. None
 * for a withdrawal to another chain, whose network the sheet could not show again. A withdrawal's ETH
 * for gas comes off the amount and is picked again, since the sheet adds it on top.
 */
export const retryOf = ({
  amount,
  tag,
  address,
  chainId,
  gas = "0",
  requestId,
  requesterPin,
}: Payee & Pick<EnginePayment, "requestId" | "requesterPin">) =>
  tag
    ? ({
        kind: "tag",
        tag,
        amount,
        ...(requestId && {
          request: { id: requestId, amount, ...(requesterPin && { requesterPin }) },
        }),
      } as const)
    : chainId !== undefined
    ? undefined
    : address
    ? ({ kind: "address", address, amount: withGas(amount, -BigInt(gas)), gas } as const)
    : ({ kind: "link", amount } as const)

/**
 * The payment notice on a payment the person queued behind the last one, which a restart of the
 * page or the app dropped before it went, as the web wallet drops one on a reload.
 */
export function droppedNotice(dropped: EngineAccount["dropped"]): PaymentNotice | undefined {
  if (!dropped) return undefined
  return { ...aboutOf(dropped), kind: "dropped" }
}

/** The payment's row as Wallet's activity draws it. */
export type PaymentRow = Omit<ActivityRowProps, "actions" | "onPress">

/**
 * A send's row at the top of Wallet's activity once Wallet carries it, until the page lists the
 * transfer itself. A paylink's own scan lists it. `words` are the web's for a row's state.
 */
export function paymentRow(
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  now: number,
  words: Readonly<Record<"sending" | "inProgress" | "failed", string>>,
): PaymentRow | undefined {
  if (!payment || payment.kind !== "send" || !onWallet(payment) || listedItem(payment, activity))
    return undefined
  const row = {
    counterparty: `@${payment.tag ?? ""}`,
    amount: grouped(signed(paymentFigure(payment.amount), "out")),
    icon: "arrow-up-right",
  } as const
  const ended = rowTime(payment.since, now)
  if (payment.step === "failed") {
    const badge = { state: "failed", label: words.failed } as const
    return { ...row, detail: words.failed, timestamp: ended, tone: "failed", badge }
  }
  if (payment.step === "settled" && payment.inBlock) return { ...row, timestamp: ended }
  const badge = { state: "progress", label: words.inProgress } as const
  const moving = { ...row, tone: "muted", badge } as const
  if (payment.step === "settled")
    return { ...moving, detail: activityCopy.status.pending, timestamp: ended }
  const detail = payment.step === "proving" ? copy.proving : words.sending
  return { ...moving, detail, timestamp: "" }
}
