/**
 * The requester's ways to be paid outside zk.money, as a payer on their link reads them: the ways a
 * link names, each way's row, and the page that pays by it with each detail to copy.
 */
import {
  BANK_FORMATS,
  bankIban,
  isSepaCountry,
  methodsFor,
  payAppLink,
  type PayDetails,
  type PayDetailsRef,
  type PayMethod,
  type RequestInlinePacket,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { toCents, usdFromCents } from "../../format"
import { truncateMiddle } from "../../truncateMiddle"
import copy from "../../requests/payMethods.copy"

/** What a way's page asks a payer for: whom, how much in base units (none for any amount), what for. */
export interface PayAsk {
  tag: string
  decimals: number
  amountAtomic?: bigint
  note?: string
}

/** What a request link asks for: no amount on a link for any amount. Legacy links are 6-dp. */
export const requestAsk = (packet: RequestInlinePacket): PayAsk => ({
  tag: packet.requesterTag,
  decimals: packet.tokenDecimals ?? 6,
  ...(packet.amountAtomic > 0n && { amountAtomic: packet.amountAtomic }),
  ...(packet.note && { note: packet.note }),
})

/** An amount in dollars, its cents rounded up so the payer never sends short. */
export const payAmount = (decimals: number, amountAtomic: bigint): string =>
  usdFromCents(toCents(amountAtomic, decimals, true))

/** The amount as the payer types it into another app: dollars and cents, no sign. */
function typedAmount(decimals: number, amountAtomic: bigint): string {
  const cents = toCents(amountAtomic, decimals, true)
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
}

/** The requester's ways a link names (`ref`), in its order; none while the record is unread. */
export function linkPayMethods(
  ref: PayDetailsRef | undefined,
  details: PayDetails | null | undefined,
): PayMethod[] {
  return ref && details ? methodsFor(details, ref.methods) : []
}

type BankMethod = Extract<PayMethod, { kind: "bank" }>

/**
 * How a bank account takes a payment, as far as its details prove it: SEPA for an IBAN in a SEPA
 * country, Local for a country's own format, nothing for an IBAN elsewhere or details as text.
 */
function bankBody(method: BankMethod): string {
  if (bankIban(method) && isSepaCountry(method.country)) return copy.bankSepa
  return method.format === "iban" || method.format === "local" ? copy.bankBody : copy.bankLocal
}

/** A way's row on the payer's list of ways to pay; a bank account names its country. */
export function payMethodRow(
  method: PayMethod,
  countryName: (code: string) => string,
): { title: string; body: string } {
  switch (method.kind) {
    case "bank":
      return {
        title: fmt(copy.bankIn, { country: countryName(method.country) }),
        body: bankBody(method),
      }
    case "app":
      return { title: copy.apps[method.app], body: method.handle }
    case "crypto":
      return { title: copy.networks[method.network], body: truncateMiddle(method.address, 12) }
    case "other":
      return { title: method.label, body: method.details }
  }
}

/** One detail of a way to pay: what it is, what it shows, and what its copy button copies, if any. */
export interface MethodDetail {
  label: string
  shown: string
  value?: string
}

export interface MethodPage {
  title: string
  how: string
  details: readonly MethodDetail[]
  /** The app's own page that pays the handle, where it has one, and its button's words. */
  open?: { label: string; href: string }
}

const detail = (label: string, value: string, shown = value): MethodDetail => ({
  label,
  shown,
  value,
})

/** How a bank prints a detail: a sort code in pairs, an IBAN in groups of four. */
function printed(key: string, value: string): string {
  if (key === "sortCode") return value.replace(/(\d{2})(?=\d)/g, "$1-")
  if (key === "iban") return value.replace(/(.{4})(?=.)/g, "$1 ")
  return value
}

/**
 * The page that pays `ask` by `method`. A bank account shows its country first, and a Czech or
 * Slovak one also the IBAN it converts to, for a payer abroad.
 */
export function payMethodPage(
  ask: PayAsk,
  method: PayMethod,
  countryName: (code: string) => string,
): MethodPage {
  const { tag, decimals, amountAtomic, note } = ask
  const amount =
    amountAtomic === undefined
      ? []
      : [
          detail(
            copy.method.amount,
            typedAmount(decimals, amountAtomic),
            payAmount(decimals, amountAtomic),
          ),
        ]
  const noted = note ? [detail(copy.method.note, note)] : []
  switch (method.kind) {
    case "bank": {
      const fields = BANK_FORMATS[method.format].fields.flatMap(({ key }) => {
        const value = method.fields[key]
        return value ? [detail(copy.bankFields[key], value, printed(key, value))] : []
      })
      const iban = method.format === "czLocal" ? bankIban(method) : undefined
      return {
        title: fmt(copy.method.bank, { tag }),
        how: copy.method.bankHow,
        details: [
          { label: copy.method.country, shown: countryName(method.country) },
          detail(copy.method.name, method.name),
          ...fields,
          ...(iban ? [detail(copy.bankFields.iban, iban, printed("iban", iban))] : []),
          ...(note ? [detail(copy.method.reference, note)] : []),
        ],
      }
    }
    case "app": {
      const app = copy.apps[method.app]
      const href = payAppLink(method.app, method.handle)
      return {
        title: fmt(copy.method.app, { tag, app }),
        how: fmt(copy.method.appHow, { app }),
        details: [detail(app, method.handle), ...amount, ...noted],
        ...(href && { open: { label: fmt(copy.method.open, { app }), href } }),
      }
    }
    case "crypto": {
      const network = copy.networks[method.network]
      return {
        title: fmt(copy.method.crypto, { tag, network }),
        how: copy.method.cryptoHow,
        details: [detail(network, method.address), ...amount, ...noted],
      }
    }
    case "other":
      return {
        title: fmt(copy.method.other, { tag, label: method.label }),
        how: copy.method.otherHow,
        details: [detail(method.label, method.details), ...amount, ...noted],
      }
  }
}
