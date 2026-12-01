/**
 * payApps — the apps and instant-payment schemes a requester can be paid through by handle, such as
 * a phone number, an email or a username. Each handle is checked for the shape its app accepts, and
 * an app with a public pay page gets a link that opens it.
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
  valid(handle: string): boolean
  /** The app's public pay page for a handle, where it has one. */
  open?(handle: string): string | undefined
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const isEmail = (h: string) => EMAIL.test(h)
/** A phone number as people type it: an optional +, then digits with spaces, dots, dashes or brackets. */
const isPhone = (h: string) => /^\+?[\d\s().-]+$/.test(h) && h.replace(/\D/g, "").length >= 6
const username = (min: number, max: number) => (h: string) =>
  new RegExp("^@?[A-Za-z0-9_.-]{" + min + "," + max + "}$").test(h)
const bare = (h: string) => h.replace(/^[@$]/, "")

export const PAY_APPS: Readonly<Record<PayApp, PayAppSpec>> = {
  // A CPF, a CNPJ, an email, a phone or a random UUID key.
  pix: {
    code: 1,
    valid: (h) =>
      isEmail(h) ||
      isPhone(h) ||
      /^\d{3}\.?\d{3}\.?\d{3}-?\d{2}$/.test(h) ||
      /^\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}$/.test(h) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(h),
  },
  // A virtual payment address: name@bank.
  upi: { code: 2, valid: (h) => /^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$/.test(h) },
  // An email, a phone or an 11-digit ABN.
  payid: {
    code: 3,
    valid: (h) => isEmail(h) || isPhone(h) || /^\d{11}$/.test(h.replace(/\s/g, "")),
  },
  // A phone or a UEN.
  paynow: {
    code: 4,
    valid: (h) => isPhone(h) || /^[0-9]{8,9}[A-Z]$|^[TSR]\d{2}[A-Z]{2}\d{4}[A-Z]$/.test(h),
  },
  interac: { code: 5, valid: (h) => isEmail(h) || isPhone(h) },
  zelle: { code: 6, valid: (h) => isEmail(h) || isPhone(h) },
  venmo: {
    code: 7,
    valid: username(5, 30),
    open: (h) => "https://venmo.com/u/" + encodeURIComponent(bare(h)),
  },
  cashapp: {
    code: 8,
    valid: (h) => /^\$?[A-Za-z][A-Za-z0-9_-]{0,19}$/.test(h),
    open: (h) => "https://cash.app/$" + encodeURIComponent(bare(h)),
  },
  swish: { code: 9, valid: isPhone },
  mobilepay: { code: 10, valid: isPhone },
  vipps: { code: 11, valid: isPhone },
  blik: { code: 12, valid: isPhone },
  bizum: { code: 13, valid: isPhone },
  twint: { code: 14, valid: isPhone },
  // An email, a paypal.me link or a PayPal.Me name.
  paypal: {
    code: 15,
    valid: (h) =>
      isEmail(h) ||
      /^(https?:\/\/)?(www\.)?paypal\.me\/[A-Za-z0-9]{1,20}\/?$/i.test(h) ||
      username(1, 20)(h),
    open: (h) =>
      isEmail(h)
        ? undefined
        : "https://paypal.me/" +
          encodeURIComponent(bare(h.replace(/^.*paypal\.me\//i, "").replace(/\/$/, ""))),
  },
  // An email or a Wisetag.
  wise: {
    code: 16,
    valid: (h) => isEmail(h) || username(3, 30)(h),
    open: (h) =>
      isEmail(h) ? undefined : "https://wise.com/pay/me/" + encodeURIComponent(bare(h)),
  },
  // A Revtag.
  revolut: {
    code: 17,
    valid: username(3, 30),
    open: (h) => "https://revolut.me/" + encodeURIComponent(bare(h)),
  },
}

/** The apps in the order the form lists them. */
export const PAY_APP_IDS = Object.keys(PAY_APPS) as PayApp[]

/** The app a record's code names; undefined for one only a newer build knows. */
export const payAppByCode = (code: number): PayApp | undefined =>
  PAY_APP_IDS.find((app) => PAY_APPS[app].code === code)

/** The page that opens the app to pay "handle", where the app has a public one. */
export const payAppLink = (app: PayApp, handle: string): string | undefined =>
  PAY_APPS[app].open?.(handle)
