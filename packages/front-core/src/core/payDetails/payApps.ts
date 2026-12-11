/**
 * payApps — the apps and instant-payment schemes a requester can be paid through by handle, such as
 * a phone number, an email or a username. An app with a public pay page gets a link that opens it.
 */

export type PayApp =
  | "pix"
  | "upi"
  | "payid"
  | "paynow"
  | "interac"
  | "zelle"
  | "venmo"
  | "cashapp"
  | "swish"
  | "mobilepay"
  | "vipps"
  | "blik"
  | "bizum"
  | "twint"
  | "paypal"
  | "wise"
  | "revolut"

interface PayAppSpec {
  /** Its code in the pay-details record. Never reused. */
  code: number
  /** The app's public pay page for a handle, where it has one. */
  open?(handle: string): string | undefined
}

/**
 * A handle that reads as the app's own tag or username, not an email or a phone number. Only such
 * a handle gets a pay-page link; the handle itself is never checked, since apps change what they
 * accept and the form warns that the details go unchecked.
 */
const isTag = (h: string) => /^[@$]?[^\s@+]+$/.test(h) && !/^[\d\s().+-]+$/.test(h)
const bare = (h: string) => h.replace(/^[@$]/, "")
const page = (base: string) => (h: string) =>
  isTag(h) ? base + encodeURIComponent(bare(h)) : undefined
const PAYPAL_ME = /^(?:https?:\/\/)?(?:www\.)?paypal\.me\/([A-Za-z0-9]{1,20})\/?$/i

export const PAY_APPS: Readonly<Record<PayApp, PayAppSpec>> = {
  pix: { code: 1 },
  upi: { code: 2 },
  payid: { code: 3 },
  paynow: { code: 4 },
  interac: { code: 5 },
  zelle: { code: 6 },
  venmo: { code: 7, open: page("https://venmo.com/u/") },
  cashapp: { code: 8, open: page("https://cash.app/$") },
  swish: { code: 9 },
  mobilepay: { code: 10 },
  vipps: { code: 11 },
  blik: { code: 12 },
  bizum: { code: 13 },
  twint: { code: 14 },
  paypal: {
    code: 15,
    open: (h) => {
      const name = PAYPAL_ME.exec(h)?.[1]
      return name ? "https://paypal.me/" + name : undefined
    },
  },
  wise: { code: 16, open: page("https://wise.com/pay/me/") },
  revolut: { code: 17, open: page("https://revolut.me/") },
}

/** The apps in the order the form lists them. */
export const PAY_APP_IDS = Object.keys(PAY_APPS) as PayApp[]

/** The app a record's code names; undefined for one only a newer build knows. */
export const payAppByCode = (code: number): PayApp | undefined =>
  PAY_APP_IDS.find((app) => PAY_APPS[app].code === code)

/** The page that opens the app to pay "handle", where the app has a public one. */
export const payAppLink = (app: PayApp, handle: string): string | undefined =>
  PAY_APPS[app].open?.(handle)
