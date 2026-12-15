import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import {
  ACTIVITY_PATH,
  CARD_PATH,
  CONTACTS_PATH,
  INVEST_PATH,
  PAYMENTS_PATH,
  PORTFOLIO_PATH,
  POTS_PATH,
  SAVINGS_PATH,
  WALLET_PATH,
} from "../navPaths"

/** The flows Payments lists light it. */
const PAYMENT_FLOWS = ["/deposit", "/send", "/links", "/withdraw"]
/** The flows that open from Requests. */
const REQUEST_FLOWS = ["/receive", REQUESTS_PATH, "/splits", "/request-links", "/pay-ways"]

/** The nav entry a route belongs to, lit on the side navigation, the phone menu and the tab bar. */
export function activePath(pathname: string): string {
  // A new request (/receive), a split, a request link and the other ways to pay belong with
  // Requests, a contact's page with Contacts.
  if (REQUEST_FLOWS.some((p) => pathname.startsWith(p))) return REQUESTS_PATH
  if (pathname.startsWith(CONTACTS_PATH) || pathname.startsWith("/connect")) return CONTACTS_PATH
  // Paylinks opens from the Wallet page and has no entry of its own in the navigation.
  if (pathname.startsWith("/paylinks")) return WALLET_PATH
  for (const p of [
    WALLET_PATH,
    PAYMENTS_PATH,
    SAVINGS_PATH,
    CARD_PATH,
    INVEST_PATH,
    POTS_PATH,
    ACTIVITY_PATH,
    "/settings",
  ]) {
    if (pathname.startsWith(p)) return p
  }
  if (PAYMENT_FLOWS.some((p) => pathname.startsWith(p))) return PAYMENTS_PATH
  return PORTFOLIO_PATH
}
