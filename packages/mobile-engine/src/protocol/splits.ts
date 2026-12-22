/**
 * Splitting a bill as its requester: the other ways a payer can pay. The page runs the web's
 * pay-details saves and the app draws their state.
 */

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
  /** Saves a way, `id`'s in place or a new one, and publishes it with no passkey. */
  savePayWay: { params: { draft: EnginePayWayDraft; id?: number }; result: PayWaySaved }
  /** Removes way `id` and publishes it with no passkey. */
  removePayWay: { params: { id: number }; result: null }
  /** A country's bank account formats, its banks' first one first. */
  bankFormats: { params: { country: string }; result: EngineBankFormat[] }
}
