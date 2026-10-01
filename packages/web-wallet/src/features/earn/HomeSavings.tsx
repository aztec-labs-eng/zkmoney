import { useState, type ReactNode } from "react"
import {
  useBalance,
  useEarn,
  useEarnService,
  EARN_TERMINAL_PHASES,
  earnMoveView,
} from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { PhoneIcon } from "../../ui/PhoneIcon"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { Link, useNavigate } from "react-router-dom"
import { useHideBalances } from "../../ui/prefs"
import { BalanceSkeleton } from "../../ui/Skeletons"
import { HomeTransactions } from "../../ui/screens/HomeTransactions"
import { EarnMoveRow } from "./EarnMoveRow"
import { isMockEarnService } from "./EarnMockPanel"
import { MoveFundsSheet } from "./EarnSheets"
import { splitTicking, usdAtomic } from "./earnFormat"
import "./earn.css"

/** Shares the Savings position with /earn; Account children keep their existing wallet data. */
export function HomeSavings({ children }: { children: ReactNode }) {
  const service = useEarnService()
  return service ? <HomeSavingsContent>{children}</HomeSavingsContent> : <>{children}</>
}

function HomeSavingsContent({ children }: { children: ReactNode }) {
  const service = useEarnService()!
  const phone = usePhoneLayout()
  const navigate = useNavigate()
  const options = isMockEarnService(service) ? service.viewOptions() : undefined
  const { summary, snapshot, moves, hydrated, now } = useEarn(options)
  const { walletBalance, balanceKnown } = useBalance()
  const [selected, setSelected] = useState<"account" | "savings">("account")
  const [sheet, setSheet] = useState(false)
  const [hideBalances, setHideBalances] = useHideBalances()
  const ticking = service.capabilities.liveEstimate && summary.funded
  const value = splitTicking(summary.estimatedValueAtomic)
  const onCheckAgain = (id: string) => void service.checkAgain(id)
  return (
    <>
      <div className="ww-savings-toolbar">
        <div className="ww-savings-tabs" role="group" aria-label="Balance account">
          {(["account", "savings"] as const).map((account) => (
            <button
              key={account}
              type="button"
              className="zkm-btn-reset"
              aria-pressed={selected === account}
              onClick={() => setSelected(account)}
            >
              {account === "account" ? "Account" : "Savings"}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="zkm-btn-reset ww-savings-move"
          onClick={() => setSheet(true)}
        >
          Move funds
        </button>
      </div>
      {selected === "account" ? (
        children
      ) : (
        <div className="ww-home-savings">
          <div className="ww-home__balance">
            <div className="ww-home__balance-label">
              <span>Balance</span>
              <button
                type="button"
                className="zkm-btn-reset ww-savings-visibility"
                aria-label="Toggle balance visibility"
                onClick={() => setHideBalances(!hideBalances)}
              >
                {phone && !hideBalances ? (
                  <PhoneIcon name="eye" size={18} />
                ) : (
                  <Icon name={hideBalances ? "eye-off" : "eye"} size={18} />
                )}
              </button>
              <span className="ww-earn-apy">{summary.apyLabel ?? "Rate unavailable"}</span>
            </div>
            {!hideBalances && !hydrated ? (
              <BalanceSkeleton />
            ) : (
              <span
                className="ww-home__balance-value ww-savings-live"
                data-testid="home-savings-balance"
                title={
                  ticking ? "Live estimate at today's rate. Updates with the network." : undefined
                }
              >
                {hideBalances ? (
                  "$••••••"
                ) : ticking ? (
                  <>
                    {value.whole}
                    <small>{value.ticking}</small>
                  </>
                ) : (
                  usdAtomic(summary.valueAtomic)
                )}
              </span>
            )}
            <Link className="ww-savings-link" to="/earn">
              View earnings <span aria-hidden>→</span>
            </Link>
          </div>
          {summary.attention.length > 0 && (
            <p role="status">A transfer needs attention. Check its status below.</p>
          )}
          <HomeTransactions
            entries={moves
              .slice()
              .sort((a, b) => b.startTime - a.startTime)
              .map((move) => ({
                id: move.id,
                ts: move.startTime,
                direction: move.kind === "stake" ? "in" : "out",
                pending: !EARN_TERMINAL_PHASES.has(move.phase),
                node: (
                  <EarnMoveRow
                    key={move.id}
                    view={earnMoveView(move, now, snapshot.health, options)}
                    onCheckAgain={onCheckAgain}
                  />
                ),
              }))}
            hydrated={hydrated}
            onViewAll={() => navigate("/earn")}
          />
        </div>
      )}
      {sheet && (
        <MoveFundsSheet
          service={service}
          summary={summary}
          walletBalance={walletBalance}
          balanceKnown={balanceKnown}
          initialSource={selected}
          onClose={() => setSheet(false)}
        />
      )}
    </>
  )
}
