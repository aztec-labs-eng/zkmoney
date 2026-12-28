import type {
  ContactRequest,
  EngineBalance,
  EngineFailure,
  EngineReply,
  EngineRequests,
  WithdrawArrivalAsk,
  WithdrawCoin,
} from "@obsidion/mobile-engine/protocol"
import { cents as centsOf, decimalText, dollars } from "../amount/amount.ts"

/** Sending funds, or asking for them. */
export type PayMode = "send" | "request"

/**
 * Where a payment goes: to a tag's account, into a paylink whoever holds it claims, or to an
 * Ethereum address, as a withdrawal.
 */
export type PayTarget = "tag" | "link" | "address"

export interface PayForm {
  amount: string
  target: PayTarget
  tag: string
  note: string
  /** The request a send to `tag` pays. */
  requestId?: string
  /**
   * The account a request link was made for, when the send pays one: the send refuses to pay should
   * `tag` name another account by then.
   */
  requesterPin?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
  /** A withdrawal's fee in base units, which comes out of the amount, once the page quotes it. */
  fee?: string
  /** What a withdrawal arrives as: on Ethereum DAI when absent, on another chain its default. */
  coin?: WithdrawCoin
  /** A fast withdrawal's prover tip in base units, already included in `fee`. */
  proverTip?: string
  /** Another chain a withdrawal lands on, and the least that lands there, as its quote names. */
  chainId?: number
  lands?: string
  /** On Ethereum, DAI base units that land as ETH for gas, on top of the amount. */
  gas?: string
}

export const EMPTY_FORM: PayForm = { amount: "", target: "tag", tag: "", note: "" }

export type Balance = Pick<EngineBalance, "atomic" | "decimals">

/** A decimal number: a phone's decimal pad types a comma in some regions. */
const AMOUNT = /^(\d+)(?:[.,](\d*))?$/

/** The typed amount in cents, when it is dollars and cents above zero. */
function cents(text: string): bigint | undefined {
  const typed = AMOUNT.exec(text.trim())
  if (!typed || (typed[2] ?? "").length > 2) return undefined
  const value = BigInt(typed[1]!) * 100n + BigInt((typed[2] ?? "").padEnd(2, "0"))
  return value > 0n ? value : undefined
}

/**
 * What a typed amount keeps: a keyboard other than the decimal pad types anything. An amount typed
 * from its separator gets the zero before it, so `.3` reads `0.3`.
 */
export const amountText = (typed: string) => typed.replace(/[^\d.,]/g, "").replace(/^[.,]/, "0$&")

/** The typed amount as the page takes it, `12.50`, or blank while it is no amount above zero. */
export function decimalAmount(text: string): string {
  const value = cents(text)
  return value === undefined ? "" : decimalText(value)
}

/** The amount as the screens show it. */
export const shownAmount = (text: string) => dollars(String(cents(text) ?? 0n), 2)

/** The typed amount as the page prices it, `12.50`; none while it is not dollars above zero. */
export const pricedAmount = (text: string) => {
  const value = cents(text)
  return value ? decimalText(value) : undefined
}

/** The typed amount in base units of `decimals`; none while it is not dollars above zero. */
export const atomicAmount = (text: string, decimals: number) => {
  const value = cents(text)
  return value === undefined ? undefined : (value * BigInt(`1${"0".repeat(decimals)}`)) / 100n
}

/** Why an amount the page cannot take shows words: none for a zero, which only disables. */
export function amountProblem(text: string): "number" | "places" | undefined {
  const typed = text.trim()
  if (!typed) return undefined
  const parts = AMOUNT.exec(typed)
  if (!parts) return "number"
  return (parts[2] ?? "").length > 2 ? "places" : undefined
}

export type AmountCheck = "blank" | "invalid" | "over" | "ok"

/** How a typed amount reads. Only a payment out of `balance` can be over it. */
export function checkAmount(text: string, balance?: Balance): AmountCheck {
  if (!text.trim()) return "blank"
  const value = cents(text)
  if (value === undefined) return "invalid"
  if (!balance) return "ok"
  // Cents against base units. The power of ten is built from text: a build that lowers `**`
  // to `Math.pow` breaks on a BigInt.
  const unit = BigInt(`1${"0".repeat(balance.decimals)}`)
  return value * unit > BigInt(balance.atomic) * 100n ? "over" : "ok"
}

/** What the app knows of the typed tag. */
export type TagCheck =
  | { status: "idle" | "checking" | "invalid" }
  /**
   * `tag` is the tag in its registered form, `typed` the text it was looked up from, and
   * `address` the account a payable tag names. A `notUpgraded` tag names an account still on a
   * retired rollup.
   */
  | { status: "payable" | "unknown" | "notUpgraded"; tag: string; typed: string; address?: string }
  | { status: "failed"; failure: EngineFailure }

export function afterFindTag(reply: EngineReply<"findTag">, typed: string): TagCheck {
  if (reply.ok) {
    const { payable, notUpgraded, tag, address } = reply.value
    const status = payable ? "payable" : notUpgraded ? "notUpgraded" : "unknown"
    return { status, tag, typed, ...(address && { address }) }
  }
  return reply.failure.code === "name.invalid"
    ? { status: "invalid" }
    : { status: "failed", failure: reply.failure }
}

type Asked<M extends keyof EngineRequests> = { method: M; params: EngineRequests[M]["params"] }

/**
 * The request a form makes of the page: a payment, a request link, or a move between the wallet and
 * Savings. All but a request link ask the passkey.
 */
export type PayRequest =
  | Asked<"send">
  | Asked<"withdraw">
  | Asked<"createPaylink">
  | Asked<"createRequestLink">
  | Asked<"moveSavings">
  | Asked<"investWithdraw">

/**
 * The price the pay sheet reads for `request`: a withdrawal on Ethereum that arrives as USDC or
 * USDT, or carries ETH for gas, while the form shows. That is before a confirm, and again once an
 * attempt failed or its passkey closed.
 */
export function arrivalAsk(
  request: PayRequest | undefined,
  formShown: boolean,
): WithdrawArrivalAsk | undefined {
  if (!formShown || request?.method !== "withdraw") return undefined
  const { address, amount, coin = "DAI", chainId, proverTip, gas } = request.params
  return chainId === undefined && (coin !== "DAI" || gas)
    ? { address, amount, coin, ...(proverTip && { proverTip }), ...(gas && { gas }) }
    : undefined
}

/**
 * Whether `gas` base units fit beside the typed amount, in `balance` and in the most one withdrawal
 * burns, `limit`.
 */
export function gasFits(text: string, gas: bigint, balance: Balance, limit?: string): boolean {
  const burn = (atomicAmount(text, balance.decimals) ?? 0n) + gas
  return burn <= BigInt(balance.atomic) && (limit === undefined || burn <= BigInt(limit))
}

/** `amount` with a share of ETH for gas added, in DAI base units; a negative one is taken off. */
export const withGas = (amount: string, gas: bigint): string =>
  gas === 0n ? amount : decimalText((cents(amount) ?? 0n) + centsOf(String(gas), 18))

/** The request the form makes as it stands, or nothing while it cannot be sent. */
export function payRequest(
  mode: PayMode,
  form: PayForm,
  tag: TagCheck,
  balance?: Balance,
): PayRequest | undefined {
  const note = form.note.trim()
  const payment = { amount: decimalAmount(form.amount), ...(note && { note }) }
  if (mode === "request") {
    // A request leaves the balance alone, and asks for any amount when blank or zero, as the web
    // wallet's does.
    return amountProblem(form.amount) ? undefined : { method: "createRequestLink", params: payment }
  }
  // A payment waits for the balance it leaves to be read.
  if (!balance || checkAmount(form.amount, balance) !== "ok") return undefined
  if (form.target === "link") return { method: "createPaylink", params: payment }
  // A withdrawal carries no note, and pays only above its fee. To another chain, only once priced.
  if (form.target === "address") {
    const { address, fee, coin, chainId, lands } = form
    const bridged = chainId !== undefined
    // The gas share leaves the balance beside the amount.
    const gas = form.gas && form.gas !== "0" ? form.gas : undefined
    return address &&
      fee &&
      (!bridged || lands) &&
      checkAmount(form.amount, { ...balance, atomic: fee }) === "over" &&
      (!gas || gasFits(form.amount, BigInt(gas), balance))
      ? {
          method: "withdraw",
          params: {
            amount: payment.amount,
            address,
            ...(!bridged && coin && coin !== "DAI" && { coin }),
            ...(bridged && { chainId, lands, ...(coin && { coin }) }),
            ...(form.proverTip && form.proverTip !== "0" && { proverTip: form.proverTip }),
            ...(gas && { gas }),
          },
        }
      : undefined
  }
  // Only the tag the lookup found, and only while its text is the one on screen.
  return tag.status === "payable" && tag.typed === form.tag.trim()
    ? {
        method: "send",
        params: {
          ...payment,
          tag: tag.tag,
          ...(form.requestId && { requestId: form.requestId }),
          ...(form.requestId && form.requesterPin && { requesterPin: form.requesterPin }),
        },
      }
    : undefined
}

/** A request to a contact, which asks for an amount above zero, unlike a request link. */
export function contactRequest(
  form: Pick<PayForm, "amount" | "note">,
  tag: string,
): ContactRequest | undefined {
  const value = cents(form.amount)
  if (value === undefined) return undefined
  const note = form.note.trim()
  return { tag, amount: decimalText(value), ...(note && { note }) }
}

/** What a payment made. */
export type PayOutcome =
  | { kind: "sent" }
  /** `asks` for a request link, which holds no funds. */
  | { kind: "link"; url: string; asks: boolean }

/** Where a reply leaves the form: an outcome, a failure to show, or the form as it was. */
export function afterPay(
  request: PayRequest,
  reply: EngineReply<PayRequest["method"]>,
): { outcome?: PayOutcome; failure?: EngineFailure } {
  // The user closed the passkey sheet: nothing was sent, and nothing needs saying.
  if (!reply.ok) return reply.failure.code === "aborted" ? {} : { failure: reply.failure }
  if (
    request.method === "send" ||
    request.method === "withdraw" ||
    request.method === "moveSavings" ||
    request.method === "investWithdraw"
  )
    return { outcome: { kind: "sent" } }
  const { url } = reply.value as { url: string }
  return { outcome: { kind: "link", url, asks: request.method === "createRequestLink" } }
}

/**
 * Where a request's reply leaves its sheet: closed once the contact has the request, else on the
 * form again, saying what went wrong. A request the sheet stopped as it closed says nothing.
 */
export function afterAsk(
  reply: EngineReply<"requestFromContact">,
): "sent" | { failure?: EngineFailure } {
  if (reply.ok) return "sent"
  return reply.failure.code === "aborted" ? {} : { failure: reply.failure }
}
