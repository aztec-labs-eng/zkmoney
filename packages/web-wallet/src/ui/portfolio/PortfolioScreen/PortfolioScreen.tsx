import { useNavigate } from "react-router-dom"
import {
  ComingSoonPill,
  MenuList,
  MenuListRow,
  PageHeader,
  PromoCard,
  PromoCarousel,
  Section,
  SectionHeader,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import {
  investOpen,
  useDayChanges,
  useInvest,
} from "@obsidion/wallet-features/flows/invest/useInvest"
import { selectDayMove } from "@obsidion/wallet-features/flows/invest/investView"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { InviteRow } from "../../invite/InviteRow/InviteRow"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { AfterActivation } from "../../onboarding/AfterActivation/AfterActivation"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useAccountTotals } from "../accountTotals"
import type { Figure } from "@obsidion/wallet-features/balanceFigure"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"
import { selectOfferedRate, selectSavingsRate } from "@obsidion/front-core"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import { useDemoMode } from "../../../dev/demoFlag"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../parts/format"
import { INVEST_PATH, SAVINGS_PATH, WALLET_PATH } from "../../shell/navPaths"
import { fmt } from "../../../lib/fmt"
import { BalanceHero } from "../BalanceHero/BalanceHero"
import { useInvestNew } from "../../invest/useInvestNew"
import { WorthAndMove } from "../../parts/WorthAndMove/WorthAndMove"
import copy from "./PortfolioScreen.copy"
import styles from "./PortfolioScreen.module.css"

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
  const { invest: listed = [] } = session.page.config
  const invest = useInvest(session)
  const investIsOpen = investOpen(listed, invest)
  const investNew = useInvestNew(investIsOpen).shown
  // With several assets, the change is the whole account's.
  const investMove = selectDayMove(invest.lines, useDayChanges(session.page, invest.lines))
  const savings = useSavings(session)
  const claimPending = useNameClaimPending(session)
  const apy = selectSavingsRate(savings, feed.arriving.savingsInto)
  const offered = selectOfferedRate(savings)
  const figure = ({ value }: Figure) =>
    hidden ? HIDDEN_BALANCE : value === undefined ? undefined : usdAtomicFloor(value)
  const busy = ({ state }: Figure) => !hidden && state !== "final"
  const investValue = (worth: string | undefined) =>
    worth === undefined || hidden ? worth : <WorthAndMove worth={worth} move={investMove} />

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
            figure={figure(totals.total) ?? ""}
            loading={!hidden && totals.total.state === "unknown"}
            busy={!hidden && totals.total.state === "provisional"}
            amountTestId="portfolio-total"
            caption={copy.totalCaption}
          >
            <UpgradeBanner />
            <MovedAccountLine />
          </BalanceHero>
          <InviteRow />
          <Section>
            <SectionHeader title={copy.accounts} />
            <MenuList ariaLabel={copy.accounts}>
              <MenuListRow
                icon="wallet"
                iconTone="brand"
                title={copy.wallet.title}
                subtitle={copy.wallet.subtitle}
                value={figure(totals.main)}
                valueTestId="wallet-balance"
                valueBusy={busy(totals.main)}
                onClick={() => navigate(WALLET_PATH)}
              />
              <MenuListRow
                icon="coins"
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
                valueBusy={busy(totals.savings)}
                onClick={() => navigate(SAVINGS_PATH)}
              />
              <MenuListRow
                icon="chart-line-up"
                iconTone="brand"
                title={copy.invest.title}
                subtitle={copy.invest.subtitle}
                titleBadge={
                  investNew ? <ComingSoonPill size="sm" label={copy.newBadge} /> : undefined
                }
                wrap
                {...(investIsOpen
                  ? {
                      value: investValue(figure(totals.invest)),
                      valueTestId: "invest-balance",
                      valueBusy: busy(totals.invest),
                      onClick: () => navigate(INVEST_PATH),
                    }
                  : { comingSoon: copy.comingSoon })}
              />
            </MenuList>
          </Section>
          <Section>
            <SectionHeader title={copy.explore} />
            <PromoCarousel ariaLabel={copy.promos.label}>
              {investIsOpen && (
                <PromoCard
                  title={copy.promos.eth.title}
                  body={copy.promos.eth.body}
                  icon="eth-line"
                  onClick={() => navigate(INVEST_PATH)}
                />
              )}
              {session.splits && (
                <PromoCard
                  title={copy.promos.split.title}
                  body={copy.promos.split.body}
                  icon="receipt"
                  onClick={() => navigate("/splits/new")}
                />
              )}
              <PromoCard
                title={copy.promos.savings.title}
                body={
                  offered === undefined
                    ? undefined
                    : fmt(copy.promos.savings.body, { apy: apyPercent(offered) })
                }
                icon="coins"
                onClick={() => navigate(SAVINGS_PATH)}
              />
              <PromoCard
                title={copy.promos.receive.title}
                body={copy.promos.receive.body}
                icon="qr-code"
                onClick={() => guard("receive", () => navigate("/receive"))}
              />
            </PromoCarousel>
          </Section>
        </div>
      )}
      <ClaimLinkPrompt />
      <AfterActivation />
    </>
  )
}
