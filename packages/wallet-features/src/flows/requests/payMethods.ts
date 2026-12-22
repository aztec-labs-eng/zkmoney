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

export interface PayAsk {
  tag: string
  decimals: number
  amountAtomic?: bigint
  note?: string
}

export const requestAsk = (packet: RequestInlinePacket): PayAsk => ({
  tag: packet.requesterTag,
  decimals: packet.tokenDecimals ?? 6,
  ...(packet.amountAtomic > 0n && { amountAtomic: packet.amountAtomic }),
  ...(packet.note && { note: packet.note }),
})

export const payAmount = (decimals: number, amountAtomic: bigint): string =>
  usdFromCents(toCents(amountAtomic, decimals, true))

function typedAmount(decimals: number, amountAtomic: bigint): string {
  const cents = toCents(amountAtomic, decimals, true)
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
}

export function linkPayMethods(
  ref: PayDetailsRef | undefined,
  details: PayDetails | null | undefined,
): PayMethod[] {
  return ref && details ? methodsFor(details, ref.methods) : []
}

type BankMethod = Extract<PayMethod, { kind: "bank" }>

function bankBody(method: BankMethod): string {
  if (bankIban(method) && isSepaCountry(method.country)) return copy.bankSepa
  return method.format === "iban" || method.format === "local" ? copy.bankBody : copy.bankLocal
}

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

export interface MethodDetail {
  label: string
  shown: string
  value?: string
}

export interface MethodPage {
  title: string
  how: string
  details: readonly MethodDetail[]
  open?: { label: string; href: string }
}

const detail = (label: string, value: string, shown = value): MethodDetail => ({
  label,
  shown,
  value,
})

function printed(key: string, value: string): string {
  if (key === "sortCode") return value.replace(/(\d{2})(?=\d)/g, "$1-")
  if (key === "iban") return value.replace(/(.{4})(?=.)/g, "$1 ")
  return value
}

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
