import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import {
  ACTIVITY_PATH,
  CONTACTS_PATH,
  INVEST_PATH,
  PAYMENTS_PATH,
  PORTFOLIO_PATH,
  POTS_PATH,
  SAVINGS_PATH,
  WALLET_PATH,
} from "../navPaths"

const PAYMENT_FLOWS = ["/deposit", "/send", "/links", "/withdraw"]
const REQUEST_FLOWS = ["/receive", REQUESTS_PATH, "/splits", "/request-links", "/pay-ways"]

export function activePath(pathname: string): string {
  if (REQUEST_FLOWS.some((p) => pathname.startsWith(p))) return REQUESTS_PATH
  if (pathname.startsWith(CONTACTS_PATH) || pathname.startsWith("/connect")) return CONTACTS_PATH
  if (pathname.startsWith("/paylinks")) return WALLET_PATH
  for (const p of [
    WALLET_PATH,
    PAYMENTS_PATH,
    SAVINGS_PATH,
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
