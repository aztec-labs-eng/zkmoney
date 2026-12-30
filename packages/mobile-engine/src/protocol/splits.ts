/**
 * Splitting a bill as its requester: the split form and the other ways a payer can pay. The page
 * runs the web's flows (wallet-features' `openSplitFlow` and the pay-details saves) and the app
 * draws their state.
 */

/** Who a share names: a zk.money @tag, a name a payer picks from the link, or anyone with it. */
export type SplitPayerView = { tag: string } | { name: string } | { open: true }

/** A place on the split form besides the requester's own, with its amount as typed. */
export interface SplitFormPlace {
  payer: SplitPayerView
  /** The custom amount as typed, such as "31.50"; empty until typed. */
  amount: string
  /** The row's title: a saved contact's name or the @tag, the name, or Anyone else. */
  title: string
}

/** Why a typed name or @tag wasn't added, as wallet-features' `AddRefusal`. */
export type SplitAddRefusal = "empty" | "self" | "already" | "long"

/** A failed command's error code, and the values its words name. */
export interface SplitFailure {
  code?: string
  data?: Readonly<Record<string, string>>
}

/**
 * The split form as wallet-features' `SplitScreenState` holds it, with `splitFormView`'s figures as
 * the list shows them, such as "$31.00". Undefined while no form is open.
 */
export interface EngineSplitForm {
  step: "form" | "ways"
  /** The bill as typed. */
  total: string
  note: string
  /** The longest note a split carries, in UTF-8 bytes. */
  noteMax: number
  /** The longest name a split carries, in UTF-8 bytes: the form refuses a longer one. */
  nameMax: number
  /** Named payers first, then the open places anyone with the link takes. */
  places: readonly SplitFormPlace[]
  custom: boolean
  /** The requester's own part as typed, with custom amounts. */
  mine: string
  /** The name the requester goes by on the split's list; empty lists their tag. */
  myName: string
  /** The account's own @tag, without the @. */
  ownTag?: string
  /** The ids of the saved ways the split shows, as `shownWays` lists them. */
  ways: readonly number[]
  refusal?: SplitAddRefusal
  /** The tag being checked against the registry before it's added. */
  checking?: string
  creating: boolean
  failure?: SplitFailure
  /** `listFull`: every place a split holds is named. */
  full: boolean
  /** `atLimit`: Fewer people is the only way to change the count. */
  atLimit: boolean
  /** The figures, once the total and the decimals are known. */
  figures: {
    /** The amounts add up and Continue goes on. */
    ready: boolean
    total?: string
    /** An even split's share. */
    each?: string
    /** What the requester gets back. */
    back?: string
    /** Custom amounts: what is left to assign, or with `over`, how much the amounts pass the total. */
    left?: string
    /** Custom amounts: `left` is over the total. */
    over?: true
    /** Custom amounts: the one empty amount that Fill in fills, `mine` for the requester's. */
    fill?: number | "mine"
  }
  /** The split was created: its page shows next. */
  created?: { index: number }
}

/** What the split form opens with, such as Receive's amount and note. */
export interface SplitFormOpen {
  action: "open"
  total?: string
  note?: string
}

/** A tap or a keystroke on the split form. Each names one of `SplitFlow`'s commands. */
export type SplitFormAction =
  | SplitFormOpen
  | { action: "close" }
  | { action: "total"; value: string }
  | { action: "note"; value: string }
  | { action: "more" }
  | { action: "fewer" }
  /** Adds a typed name or @tag. Resolves with whether it was added. */
  | { action: "add"; typed: string }
  | { action: "remove"; place: number }
  | { action: "rename"; place: number; name: string }
  | { action: "typing" }
  | { action: "custom" }
  | { action: "even" }
  | { action: "amount"; place: number; value: string }
  | { action: "myName"; name: string }
  | { action: "mine"; value: string }
  | { action: "fill"; place: number | "mine" }
  | { action: "next" }
  | { action: "back" }
  | { action: "way"; id: number; on: boolean }
  /** Saves the split and publishes it in one sponsored transaction. It asks for no passkey. */
  | { action: "create" }

/** A saved way's words. */
export interface EnginePayWayWords {
  kind: "bank" | "app" | "crypto" | "other"
  /** Its name, such as PayPal or the bank's name. */
  name: string
  /** Its name and account, as a row shows it on one line. */
  inline: string
  /** The account a payment lands in, as the confirm sheet's Paid into shows it. */
  account: string
}

/** A field of a bank account's form, in the order the form shows them. */
export interface EngineBankField {
  key: string
  label: string
  optional?: true
  placeholder?: string
}

/** One of a country's bank account formats, such as IBAN or sort code and account number. */
export interface EngineBankFormat {
  id: string
  label: string
  fields: readonly EngineBankField[]
}

/** A pay app a way can name, such as PayPal. */
export interface EnginePayApp {
  id: string
  name: string
}

/** A way as its form holds it, every field raw text: wallet-features' `PayWayDraft`. */
export type EnginePayWayDraft =
  | {
      kind: "bank"
      country: string
      format: string
      name: string
      fields: Readonly<Record<string, string>>
    }
  | { kind: "app"; app: string; handle: string }
  | { kind: "other"; label: string; details: string }

/** One of the account's saved ways to get paid. */
export interface EnginePayWay extends EnginePayWayWords {
  id: number
  /** Its title on the list, such as "Bank account (United Kingdom)". */
  title: string
  /** Its account detail on the list, partly hidden. */
  detail: string
  /** The form that edits it; a way no form edits has none. */
  draft?: EnginePayWayDraft
}

/** The account's other ways to get paid, and what their forms offer. */
export interface EnginePayWays {
  loaded: boolean
  ways: readonly EnginePayWay[]
  /** The record holds every way it can: Add a way is off. */
  full: boolean
  /** A save's publish is on its way, which existing links pick up once it lands. */
  publishing: boolean
  apps: readonly EnginePayApp[]
  /** The app Something else opens on, as the web's form does. */
  defaultApp: string
  /** The countries a bank account can be in, by name, and the device's own first. */
  countries: readonly { code: string; name: string }[]
  defaultCountry?: string
}

/**
 * What a way's save answers: saved, each refused field's problem as front-core's
 * `PayMethodProblems` names it, or that the record is full.
 */
export type PayWaySaved =
  | { saved: true; id: number }
  | { problems: Readonly<Record<string, string>> }
  | { full: true }

export interface SplitRequests {
  /** The split form's commands. Resolves with whether `add` added, null for every other. */
  splitFormAction: { params: SplitFormAction; result: boolean | null }
  /** Saves a way, `id`'s in place or a new one, and publishes it with no passkey. */
  savePayWay: { params: { draft: EnginePayWayDraft; id?: number }; result: PayWaySaved }
  /** Removes way `id` and publishes it with no passkey. */
  removePayWay: { params: { id: number }; result: null }
  /** A country's bank account formats, its banks' first one first. */
  bankFormats: { params: { country: string }; result: EngineBankFormat[] }
}
