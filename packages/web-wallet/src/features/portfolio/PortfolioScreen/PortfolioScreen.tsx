import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  BalanceHeroCard,
  MenuList,
  MenuListRow,
  PageHeader,
  PromoCard,
  PromoCarousel,
  SectionHeader,
  type HomeQuickAction,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import { useActionGuard } from "../../actionGate"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { BackupNudge } from "../../backupPasskey/BackupNudge/BackupNudge"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { useNameClaimPending } from "../../registration/openRegistration"
import { useAccountTotals } from "../accountTotals"
import { apyPercent } from "../../savings/EarningsCalculator"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import { selectSavingsRate } from "../../savings/savingsLine"
import { useSavings } from "../../savings/useSavings"
import { useFreshAddressAvailable } from "../../withdraw/freshAddressAvailability"
import { useWithdrawChains } from "../../withdraw/useWithdrawChains"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import type { WithdrawLocationState } from "../../../session/routeStates"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import { SAVINGS_PATH, WALLET_PATH } from "../../../ui/navPaths"
import { AppMarks } from "../../../ui/AppMarks/AppMarks"
import { ChainStack } from "../../../ui/flow/ChainStack/ChainStack"
import { fmt } from "../../../lib/fmt"
import copy from "./PortfolioScreen.copy"
import styles from "./PortfolioScreen.module.css"

/** A dollar figure split at its cents, as the hero sets them. */
const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/** The whole account at a glance: its total, the ways to move funds, and each account. */
export function PortfolioScreen() {
  return (
    <ActivityDetailHost>
      <Portfolio />
    </ActivityDetailHost>
  )
}

function Portfolio() {
  const navigate = useNavigate()
  const guard = useActionGuard()
  const { database, device } = useSession()
  const hidden = useStore(device, (s) => s.hideBalances)
  const { feed } = useActivityHost()
  const totals = useAccountTotals(feed)
  const savings = useSavings()
  const fresh = useFreshAddressAvailable() === true
  const withdrawChains = useWithdrawChains()
  const claimPending = useNameClaimPending()
  const [moving, setMoving] = useState(false)
  const apy = selectSavingsRate(savings)
  const syncing = useStore(useSession().balances.view, (v) => v.syncing)
  const figure = (value: bigint | undefined) =>
    hidden ? HIDDEN_BALANCE : value === undefined ? undefined : usdAtomicFloor(value)
  const total = figure(totals.total)

  const actions: HomeQuickAction[] = [
    {
      title: copy.actions.deposit,
      icon: "arrow-down-line",
      onClick: () => guard("deposit", () => navigate("/deposit")),
    },
    {
      title: copy.actions.send,
      icon: "arrow-right-up-line",
      onClick: () => guard("send", () => navigate("/send")),
    },
    ...(savings.available
      ? [
          {
            title: copy.actions.move,
            icon: "arrow-left-right-fill",
            onClick: () => guard("savings", () => setMoving(true)),
          },
        ]
      : []),
    {
      title: copy.actions.withdraw,
      icon: "expand-right-line",
      onClick: () => guard("withdraw", () => navigate("/withdraw")),
    },
  ]

  return (
    <>
      <LandingNotices />
      {claimPending ? (
        <ActivationHome />
      ) : (
        <div className={styles.page} data-testid="portfolio">
          <PageHeader
            title={copy.title}
            currency={copy.currency}
            hideBalance={{
              hidden,
              label: copy.toggleBalance,
              onToggle: () => void savePrefs(database, { hideBalances: String(!hidden) }),
            }}
          />
          <BalanceHeroCard
            {...splitCents(total ?? "")}
            loading={total === undefined}
            busy={syncing}
            amountTestId="portfolio-total"
            caption={savings.available ? copy.totalCaption : copy.walletCaption}
            actions={actions}
          >
            <UpgradeBanner />
            <BackupNudge />
            {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
            <MovedAccountLine />
          </BalanceHeroCard>
          <section className={styles.section}>
            <SectionHeader title={copy.accounts} />
            <MenuList ariaLabel={copy.accounts}>
              <MenuListRow
                icon="wallet-line"
                title={copy.wallet.title}
                subtitle={copy.wallet.subtitle}
                value={figure(totals.main.known ? totals.main.shown : undefined)}
                valueTestId="wallet-balance"
                valueBusy={syncing || totals.main.updating}
                onClick={() => navigate(WALLET_PATH)}
              />
              {savings.available && (
                <MenuListRow
                  icon="line-chart-line"
                  title={copy.savings.title}
                  subtitle={
                    apy === undefined
                      ? copy.savings.subtitle
                      : fmt(copy.savings.earning, { apy: apyPercent(apy) })
                  }
                  subtitleTone={apy === undefined ? "default" : "positive"}
                  value={figure(totals.savings)}
                  valueTestId="savings-balance"
                  onClick={() => navigate(SAVINGS_PATH)}
                />
              )}
              <MenuListRow
                icon="coins-line"
                title={copy.invest.title}
                subtitle={copy.invest.subtitle}
                dimmed
              />
              <MenuListRow
                icon="safe-line"
                title={copy.pots.title}
                subtitle={copy.pots.subtitle}
                dimmed
              />
            </MenuList>
          </section>
          <section className={styles.section}>
            <SectionHeader title={copy.explore} />
            <PromoCarousel
              ariaLabel={copy.promos.label}
              nextLabel={copy.promos.next}
              previousLabel={copy.promos.previous}
            >
              <PromoCard
                tone="gold"
                title={copy.promos.paylink.title}
                body={copy.promos.paylink.body}
                onClick={() => guard("link", () => navigate("/links/new"))}
              />
              <PromoCard
                tone="violet"
                title={copy.promos.apps.title}
                art={<AppMarks />}
                onClick={() => guard("withdraw", () => navigate("/withdraw"))}
              />
              {fresh && (
                <PromoCard
                  tone="green"
                  title={copy.promos.fresh.title}
                  art={<ChainStack chains={withdrawChains} size={26} />}
                  onClick={() =>
                    guard("withdraw", () =>
                      navigate("/withdraw", {
                        state: { withdraw: {} } satisfies WithdrawLocationState,
                      }),
                    )
                  }
                />
              )}
            </PromoCarousel>
          </section>
        </div>
      )}
      <ClaimLinkPrompt />
      {moving && <MoveFundsSheet direction="in" onClose={() => setMoving(false)} />}
    </>
  )
}
