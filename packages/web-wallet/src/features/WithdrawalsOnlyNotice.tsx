import type { ReactNode } from "react"
import { Link, matchPath, useLocation } from "react-router-dom"
import {
  useWithdrawalsOnly,
  WITHDRAWALS_ONLY_MESSAGE,
  WITHDRAWALS_ONLY_TITLE,
} from "./withdrawalsOnly"
import { loadWalletIdentity } from "./identity/walletIdentity"
import "../ui/configNotice.css"

export function WithdrawalsOnlyNotice() {
  return (
    <section role="status" style={{ padding: 24 }}>
      <h2>{WITHDRAWALS_ONLY_TITLE}</h2>
      <p>{WITHDRAWALS_ONLY_MESSAGE}</p>
      <p>
        <Link to="/withdraw">Withdraw funds</Link>
      </p>
      {!loadWalletIdentity() && (
        <p>
          <Link to="/enter">Log in to withdraw</Link>
        </p>
      )}
      <Link to="/">Back to wallet</Link>
    </section>
  )
}

export function WithdrawalsOnlyGate({ children }: { children: ReactNode }) {
  return useWithdrawalsOnly() ? <WithdrawalsOnlyNotice /> : children
}

/** Entry pages outside the signed-in action gates. */
export function WithdrawalsOnlyRoutes({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const restricted = useWithdrawalsOnly()
  const blocked = ["/send", "/contacts/:idOrTag/send", "/pay/:tag", "/request", "/claim/*"].some(
    (path) => matchPath(path, pathname),
  )
  return restricted && blocked ? <WithdrawalsOnlyNotice /> : children
}

export function WithdrawalsOnlyBanner() {
  if (!useWithdrawalsOnly()) return null
  return (
    <div
      className="ww-config-notice ww-config-notice--warning"
      role="status"
      style={{ position: "relative", zIndex: "auto" }}
    >
      <span className="ww-config-notice__text">
        Maintenance. Withdrawals only. Do not send funds to this wallet or its deposit addresses.
      </span>
      <Link className="ww-config-notice__action" to="/withdraw">
        Withdraw funds
      </Link>
    </div>
  )
}
