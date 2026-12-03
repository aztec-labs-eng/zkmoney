import { useNavigate } from "react-router-dom"
import {
  MenuList,
  MenuListRow,
  PageHeader,
  PromoCard,
  PromoCarousel,
  Section,
  SectionHeader,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { InviteRow } from "../../invite/InviteRow/InviteRow"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useAccountTotals } from "../accountTotals"
import { apyPercent } from "../../savings/EarningsCalculator"
import { selectSavingsRate } from "@obsidion/front-core"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import { useFreshAddressAvailable } from "@obsidion/wallet-features/flows/withdraw/useSwapAvailability"
import { useWithdrawChains } from "../../withdraw/useWithdrawChains"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import type { WithdrawLocationState } from "../../../session/routeStates"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../parts/format"
import { SAVINGS_PATH, WALLET_PATH } from "../../shell/navPaths"
import { AppMarks } from "../../parts/AppMarks/AppMarks"
import { ChainStack } from "../../parts/flow/ChainStack/ChainStack"
import { fmt } from "../../../lib/fmt"
import { BalanceHero } from "../BalanceHero/BalanceHero"
import copy from "./PortfolioScreen.copy"
import styles from "./PortfolioScreen.module.css"
import { NEW_LINK_PATH, newLinkOpenedFrom } from "../../paylink/NewLinkScreen/NewLinkScreen"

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
  const session = useSession()
  const guard = useScreenFlow(
    {
      state: useActionState(session, useDemoMode().active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const { database, device } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const { feed } = useActivityHost()
  const totals = useAccountTotals(feed)
  const savings = useSavings(session)
  const fresh = useFreshAddressAvailable(session) === true
  const withdrawChains = useWithdrawChains()
  const claimPending = useNameClaimPending(session)
  const apy = selectSavingsRate(savings, feed.arriving.savingsInto)
  const figure = (value: bigint | undefined) =>
    hidden ? HIDDEN_BALANCE : value === undefined ? undefined : usdAtomicFloor(value)
  const total = figure(totals.total)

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
          <BalanceHero
            figure={total ?? ""}
            loading={total === undefined}
            busy={totals.busy}
            amountTestId="portfolio-total"
            caption={copy.totalCaption}
          >
            <UpgradeBanner />
            {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
            <MovedAccountLine />
          </BalanceHero>
          <InviteRow />
          <Section>
            <SectionHeader title={copy.accounts} />
            <MenuList ariaLabel={copy.accounts}>
              <MenuListRow
                icon="wallet-line"
                iconTone="brand"
                title={copy.wallet.title}
                subtitle={copy.wallet.subtitle}
                value={figure(totals.main.known ? totals.main.shown : undefined)}
                valueTestId="wallet-balance"
                valueBusy={totals.busy}
                onClick={() => navigate(WALLET_PATH)}
              />
              <MenuListRow
                icon="line-chart-line"
                iconTone="brand"
                title={copy.savings.title}
                subtitle={
                  apy === undefined
                    ? copy.savings.subtitle
                    : fmt(copy.savings.earning, { apy: apyPercent(apy) })
                }
                subtitleTone={apy === undefined ? "default" : "positive"}
                value={figure(totals.savings)}
                valueTestId="savings-balance"
                valueBusy={totals.syncing}
                onClick={() => navigate(SAVINGS_PATH)}
              />
              <MenuListRow
                icon="coins-line"
                iconTone="brand"
                title={copy.invest.title}
                subtitle={copy.invest.subtitle}
                comingSoon={copy.comingSoon}
              />
              <MenuListRow
                icon="safe-line"
                iconTone="brand"
                title={copy.pots.title}
                subtitle={copy.pots.subtitle}
                comingSoon={copy.comingSoon}
              />
            </MenuList>
          </Section>
          <Section>
            <SectionHeader title={copy.explore} />
            <PromoCarousel ariaLabel={copy.promos.label}>
              <PromoCard
                tone="gold"
                title={copy.promos.paylink.title}
                body={copy.promos.paylink.body}
                onClick={() => guard("link", () => navigate(NEW_LINK_PATH, newLinkOpenedFrom("/")))}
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
          </Section>
        </div>
      )}
      <ClaimLinkPrompt />
    </>
  )
}
