import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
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
import { parseUsdToAtomic, splitTicking, usdAtomic } from "./earnFormat"
import "./earn.css"

type AccountSelection = "account" | "savings"
const AccountContext = createContext<ReactNode>(null)

export function SavingsAccountLabel() {
  return useContext(AccountContext) ?? <span>Balance</span>
}

export function SavingsActions({
  onAdd,
  onMove,
  onWithdraw,
  account = false,
  moveDisabled = false,
}: {
  onAdd: () => void
  onMove: () => void
  onWithdraw?: () => void
  account?: boolean
  moveDisabled?: boolean
}) {
  const navigate = useNavigate()
  const actions = account
    ? [
        { label: "Receive", path: "M19 5 5 19M5 7v12h12", run: () => navigate("/receive") },
        { label: "Send", path: "M5 19 19 5M7 5h12v12", run: () => navigate("/send") },
        { label: "Move", path: "M4 7h16m-5-5 5 5-5 5M20 17H4m5-5-5 5 5 5", run: onMove },
        { label: "Withdraw", path: "M4 4v16M9 12h12m-6-6 6 6-6 6", run: onWithdraw },
      ]
    : [
        { label: "Add funds", path: "M19 5 5 19M5 7v12h12", run: onAdd },
        { label: "Move to Main", path: "M4 7h16m-5-5 5 5-5 5M20 17H4m5-5-5 5 5 5", run: onMove },
        { label: "Withdraw", path: "M4 4v16M9 12h12m-6-6 6 6-6 6", run: onWithdraw },
      ]
  return (
    <div className="ww-core-actions">
      {actions.map(({ label, path, run }) => (
        <button
          type="button"
          className="zkm-btn-reset"
          key={label}
          onClick={run}
          disabled={!run || (label === "Move to Main" && moveDisabled)}
          title={!run ? "Withdraw Savings to Ethereum is coming soon" : undefined}
          data-testid={
            label === "Add funds"
              ? "savings-add-funds"
              : label === "Move" || label === "Move to Main"
              ? "savings-move-funds"
              : undefined
          }
        >
          <span>
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden
            >
              <path d={path} />
            </svg>
          </span>
          {label}
        </button>
      ))}
    </div>
  )
}

const ActionsContext = createContext<ReactNode>(null)
export function SavingsAccountActions({ children }: { children: ReactNode }) {
  return useContext(ActionsContext) ?? children
}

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
  const [sheet, setSheet] = useState<AccountSelection | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pickerOpen) return
    const outside = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPickerOpen(false)
        pickerRef.current?.querySelector<HTMLButtonElement>("button")?.focus()
      }
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("keydown", escape)
    }
  }, [pickerOpen])
  const [hideBalances, setHideBalances] = useHideBalances()
  const ticking = service.capabilities.liveEstimate && summary.funded
  const value = splitTicking(summary.estimatedValueAtomic)
  const onCheckAgain = (id: string) => void service.checkAgain(id)
  const accountAtomic = balanceKnown ? parseUsdToAtomic(walletBalance) : null
  const show = (amount: bigint | null) =>
    hideBalances ? "$••••••" : amount === null ? "—" : usdAtomic(amount)
  const picker = (
    <div className="ww-core-picker" ref={pickerRef}>
      <button
        type="button"
        className="zkm-btn-reset ww-core-picker__trigger"
        aria-expanded={pickerOpen}
        aria-label="Select account"
        aria-controls="savings-account-options"
        onClick={() => setPickerOpen(!pickerOpen)}
      >
        {selected === "account" ? "Main account" : "Savings"}
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
          <path
            d={pickerOpen ? "M3 7.5 6 4.5 9 7.5" : "M3 4.5 6 7.5 9 4.5"}
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {pickerOpen && (
        <div
          className="ww-core-picker__menu"
          id="savings-account-options"
          role="group"
          aria-label="Accounts"
        >
          <small>Accounts</small>
          {(["account", "savings"] as const).map((account) => (
            <button
              type="button"
              className="zkm-btn-reset"
              key={account}
              aria-pressed={selected === account}
              aria-label={account === "account" ? "Main account" : "Savings"}
              onClick={() => {
                setSelected(account)
                setPickerOpen(false)
                requestAnimationFrame(() =>
                  pickerRef.current?.querySelector<HTMLButtonElement>("button")?.focus(),
                )
              }}
            >
              <span className="ww-core-avatar" aria-hidden>
                {account === "account" ? "M" : "S"}
              </span>
              <span>
                <b>{account === "account" ? "Main account" : "Savings"}</b>
                <small>
                  {account === "account" ? "Day-to-day" : summary.apyLabel ?? "Rate unavailable"}
                </small>
              </span>
              <strong>
                {show(
                  account === "account"
                    ? accountAtomic
                    : hydrated
                    ? summary.estimatedValueAtomic
                    : null,
                )}
              </strong>
              <span className="ww-core-picker__check" aria-hidden>
                {selected === account ? "✓" : ""}
              </span>
            </button>
          ))}
          <div className="ww-core-picker__total">
            <span>Total balance</span>
            <b>
              {show(
                accountAtomic === null || !hydrated
                  ? null
                  : accountAtomic + summary.estimatedValueAtomic,
              )}
            </b>
          </div>
        </div>
      )}
    </div>
  )
  const actions = (
    <SavingsActions
      account={selected === "account"}
      moveDisabled={!summary.canExit}
      onAdd={() => setSheet("account")}
      onMove={() => setSheet(selected)}
      onWithdraw={selected === "account" ? () => navigate("/withdraw") : undefined}
    />
  )
  return (
    <AccountContext.Provider value={picker}>
      <ActionsContext.Provider value={actions}>
        <div className="ww-shared-account">
          {selected === "account" ? (
            children
          ) : (
            <div className="ww-home-savings">
              <div className="ww-home__balance">
                <div className="ww-home__balance-label">
                  {picker}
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
                </div>
                {!hideBalances && !hydrated ? (
                  <BalanceSkeleton />
                ) : (
                  <span
                    className="ww-home__balance-value ww-savings-live"
                    data-testid="home-savings-balance"
                    title={
                      ticking
                        ? "Live estimate at today's rate. Updates with the network."
                        : undefined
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
              </div>
              {actions}
              <div className="ww-core-meta">
                <span className="ww-earn-apy">{summary.apyLabel ?? "Rate unavailable"}</span>
                <span>
                  Total earnings <b>{show(summary.growthAtomic ?? (summary.funded ? null : 0n))}</b>
                </span>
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
              <Link className="ww-home-savings__view" to="/earn">
                View Savings <span aria-hidden>→</span>
              </Link>
            </div>
          )}
          {sheet && (
            <MoveFundsSheet
              service={service}
              summary={summary}
              walletBalance={walletBalance}
              balanceKnown={balanceKnown}
              initialSource={sheet}
              onClose={() => setSheet(null)}
            />
          )}
        </div>
      </ActionsContext.Provider>
    </AccountContext.Provider>
  )
}
