import type { AppKind, PayMethod } from "@obsidion/front-core"
import { fmt } from "../../lib/fmt"
import copy from "./payMethods.copy"

/** The icon that leads each kind of way that has no brand tile of its own. */
export const PAY_KIND_ICON: Record<PayMethod["kind"], string> = {
  iban: "bank",
  usBank: "bank",
  bank: "bank",
  revolut: "wallet",
  venmo: "wallet",
  paypal: "wallet",
  crypto: "coins",
  other: "payments-arrows",
}

/** The app whose brand tile leads a kind of way, if it is one. */
export const payKindBrand = (kind: PayMethod["kind"]): AppKind | undefined =>
  kind === "revolut" || kind === "venmo" || kind === "paypal" ? kind : undefined

export interface PayMethodRow {
  id: number
  /** The app whose brand tile leads the row; an icon leads every other row. */
  brand?: AppKind
  icon: string
  label: string
  /** The account the payer types into their bank or wallet. */
  account?: string
  lines: string[]
  /** What the copy button puts on the clipboard. */
  value: string
  /** The app's own pay page for the handle, which the row opens in place of copying. */
  href?: string
}

/** An IBAN in groups of four, the way banks print it. */
const grouped = (iban: string) => iban.replace(/\s+/g, "").replace(/(.{4})(?=.)/g, "$1 ")

const bare = (handle: string) => handle.trim().replace(/^@/, "")

const APP_PAGES = {
  revolut: (handle: string) => `https://revolut.me/${encodeURIComponent(bare(handle))}`,
  venmo: (handle: string) => `https://venmo.com/u/${encodeURIComponent(bare(handle))}`,
  paypal: (handle: string) => {
    const name = bare(handle).replace(/^(https?:\/\/)?(www\.)?paypal\.me\//i, "")
    return name.includes("@") ? undefined : `https://paypal.me/${encodeURIComponent(name)}`
  },
}

export function payMethodRow(method: PayMethod): PayMethodRow {
  const { id } = method
  switch (method.kind) {
    case "iban":
      return {
        id,
        icon: PAY_KIND_ICON[method.kind],
        label: copy.bankIban,
        account: grouped(method.iban),
        lines: [
          method.bic ? `${method.name} · ${fmt(copy.bic, { bic: method.bic })}` : method.name,
        ],
        value: method.iban.replace(/\s+/g, ""),
      }
    case "usBank":
      return {
        id,
        icon: PAY_KIND_ICON[method.kind],
        label: copy.bankUs,
        account: fmt(copy.usAccount, { routing: method.routing, account: method.account }),
        lines: [method.name],
        value: `${method.routing} ${method.account}`,
      }
    case "bank":
      return {
        id,
        icon: PAY_KIND_ICON[method.kind],
        label: fmt(copy.bank, { country: method.country }),
        account: method.details,
        lines: [method.name],
        value: method.details,
      }
    case "revolut":
    case "venmo":
    case "paypal":
      return {
        id,
        brand: method.kind,
        icon: PAY_KIND_ICON[method.kind],
        label: copy[method.kind],
        lines: [method.handle],
        value: method.handle,
        href: APP_PAGES[method.kind](method.handle),
      }
    case "crypto":
      return {
        id,
        icon: PAY_KIND_ICON[method.kind],
        label: copy[method.network],
        account: method.address,
        lines: [],
        value: method.address,
      }
    case "other":
      return {
        id,
        icon: PAY_KIND_ICON[method.kind],
        label: method.label,
        account: method.details,
        lines: [],
        value: method.details,
      }
  }
}
