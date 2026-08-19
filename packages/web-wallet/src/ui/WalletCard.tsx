import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  GlassCircleButton,
  HomeQuickActionsRow,
  Icon,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import { usdBalance } from "./format"
import { ActivityListSkeleton, BalanceSkeleton } from "./Skeletons"
import type { ActivityEntry } from "./screens/useActivityEntries"

export type WalletAction = "deposit" | "send" | "receive" | "withdraw"

/** How many rows Home shows before "View all" — fixed, per the frames. */
export const HOME_TX_COUNT = 3

type Tab = "transactions" | "pending"

/**
 * The wallet card: balance header, four-action row, then either the empty-state deposit card
 * (zero balance, no transactions) or the Transactions/Pending truncated list. Identical on both
 * breakpoints; data comes from the shell so the mobile top bar can share it.
 */
export function WalletCard({
  entries,
  hydrated,
  walletBalance,
  balanceKnown,
  hideBalance,
  onToggleHideBalance,
  onAction,
}: {
  entries: ActivityEntry[]
  hydrated: boolean
  walletBalance: string
  balanceKnown: boolean
  hideBalance: boolean
  onToggleHideBalance: () => void
  onAction: (action: WalletAction) => void
}) {
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>("transactions")

  const populated = Number.parseFloat(walletBalance) > 0 || entries.length > 0
  const loaded = hydrated && balanceKnown
  const visible = entries.filter((e) => (tab === "pending" ? e.actionable : !e.actionable))

  return (
    <section className="wws-wallet" data-testid="wallet-card">
      <div className="wws-wallet__balhead">
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          Balance
        </span>
        <GlassCircleButton ariaLabel="Toggle balance visibility" onClick={onToggleHideBalance}>
          <Icon name={hideBalance ? "eye-off" : "eye"} size={14} color="#fff" />
        </GlassCircleButton>
      </div>
      {!hideBalance && !balanceKnown ? (
        <BalanceSkeleton />
      ) : (
        <span className="wws-wallet__figure" data-testid="balance-figure">
          {hideBalance ? "$••••••" : usdBalance(walletBalance)}
        </span>
      )}

      <div className="wws-wallet__actions">
        <HomeQuickActionsRow
          actions={[
            { title: "Deposit", icon: "tray-deposit", onClick: () => onAction("deposit") },
            { title: "Send", icon: "send", onClick: () => onAction("send") },
            { title: "Receive", icon: "receive", onClick: () => onAction("receive") },
            { title: "Withdraw", icon: "tray-withdraw", onClick: () => onAction("withdraw") },
          ]}
        />
      </div>

      {!loaded ? (
        <div className="wws-wallet__body">
          <ActivityListSkeleton rows={HOME_TX_COUNT} />
        </div>
      ) : populated ? (
        <div className="wws-wallet__body" data-testid="wallet-populated">
          <div className="wws-txhead">
            <div className="wws-tabs" role="tablist" aria-label="Transaction list">
              {(["transactions", "pending"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  className={["zkm-btn-reset wws-tab", tab === t ? "wws-tab--active" : ""]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => setTab(t)}
                >
                  {t === "transactions" ? "Transactions" : "Pending"}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable wws-viewall"
              onClick={() => navigate(`/activity?tab=${tab}`)}
            >
              View all
            </button>
          </div>
          <div className="wws-txlist">
            {visible.slice(0, HOME_TX_COUNT).map((entry) => entry.node)}
            {visible.length === 0 && (
              <div className="wws-list-empty">
                {tab === "pending" ? "Nothing pending." : "No transactions yet."}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="wws-wallet__body wws-empty" data-testid="wallet-empty">
          <div className="wws-empty__art" aria-hidden>
            <span className="wws-coin wws-coin--back" />
            <span className="wws-coin">DAI</span>
            <span className="wws-chip">
              <b>DAI</b>
              <i>Ethereum ERC20</i>
            </span>
            <span className="wws-chip wws-chip--right">
              <b>Deposit</b>
              <i>Free</i>
            </span>
          </div>
          <PrimaryGradientButton title="Deposit funds" onClick={() => onAction("deposit")} />
        </div>
      )}
    </section>
  )
}
