/**
 * Splitting a bill as its requester: the split form, a split's page, and the other ways a
 * payer can pay. The page runs the web's flows (wallet-features' `openSplitFlow`,
 * `openSplitPageFlow` and the pay-details saves) and the app draws their state
 * (internal-docs/mobile/README.md, "Splitting a bill").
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

/** How a payer said they paid, or a saved way's words. */
export interface EnginePayWayWords {
  kind: "bank" | "app" | "crypto" | "other"
  /** Its name, such as PayPal or the bank's name. */
  name: string
  /** Its name and account, as a row shows it on one line. */
  inline: string
  /** The account a payment lands in, as the confirm sheet's Paid into shows it. */
  account: string
}

/** What a request's payer says they paid another way, as the web's request link page words it. */
export interface RequestClaim {
  /** The payer: a contact's name or @tag, or "Someone". */
  title: string
  /** "Says they paid by Chase". */
  line: string
  /** What the request asks for. Absent on a link that takes any amount. */
  amount?: string
  method?: EnginePayWayWords
}

/** A share on a split's page, as wallet-features' `SplitShareRow`. */
export interface EngineSplitShareRow {
  share: number
  who: SplitPayerView | { address: string }
  /** The row's title: a contact's name, the @tag, the name, the short address, or the open place. */
  title: string
  amount: string
  status: "paid" | "paidOutside" | "claimed" | "declined" | "owed"
  via?: "zkMoney" | "wallet"
  /** When it was paid, in ms. */
  at?: number
  /** The way a payer said they paid with. */
  method?: EnginePayWayWords
  /** The requester can settle the share: Confirm a claim, or Mark as paid. */
  markable?: true
}

/**
 * The split the app opened last, as the web's split page shows it. Undefined while none is open.
 */
export interface EngineSplitPage {
  index: number
  /** The device holds the split's record. False while it loads, or when it never will. */
  loaded: boolean
  /** The device holds no split at `index`. */
  missing?: true
  note?: string
  /** The link every payer opens, once its key is read. */
  url?: string
  count: number
  paidCount: number
  /** What the shares add up to, and what of it is paid. */
  owed: string
  paid: string
  /** What of `owed` is paid, in percent to one decimal, as the web's bar fills. */
  paidPercent: number
  /** Every share asks the same amount: that amount. */
  each?: string
  paidRows: readonly EngineSplitShareRow[]
  owing: readonly EngineSplitShareRow[]
  /** Each open place nobody has paid yet, in the split's order. */
  open: readonly EngineSplitShareRow[]
  everyonePaid: boolean
  cancelled: boolean
  /** The split shows its payers other ways to pay. */
  hasWays: boolean
  /** The sheet over the page: a share's payment to confirm, or the split to cancel. */
  sheet?: { kind: "confirm"; share: number } | { kind: "cancel" }
  busy: boolean
  failed?: SplitFailure & { kind: "confirm" | "cancel" }
}

/** A tap on a split's page. `open` shows split `index`. */
export type SplitPageAction =
  | { action: "open"; index: number }
  | { action: "close" }
  | { action: "openConfirm"; share: number }
  | { action: "openCancel" }
  | { action: "closeSheet" }
  /** The open sheet's share is paid, claimed or not. A sponsored publish, with no passkey. */
  | { action: "confirm" }
  /** Cancels the split. A sponsored publish, with no passkey. */
  | { action: "cancel" }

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
  /** A split page's commands. Each settles once its step ends; a failure shows on the page. */
  splitPageAction: { params: SplitPageAction; result: null }
  /** Saves a way, `id`'s in place or a new one, and publishes it with no passkey. */
  savePayWay: { params: { draft: EnginePayWayDraft; id?: number }; result: PayWaySaved }
  /** Removes way `id` and publishes it with no passkey. */
  removePayWay: { params: { id: number }; result: null }
  /** A country's bank account formats, its banks' first one first. */
  bankFormats: { params: { country: string }; result: EngineBankFormat[] }
}
