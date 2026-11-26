import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  BalanceHeroCard,
  InviteCard,
  MenuList,
  MenuListRow,
  PageHeader,
  PromoCard,
  PromoCarousel,
  SectionHeader,
  type HomeQuickAction,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { useActionGuard } from "@obsidion/wallet-features/flows/useActionGate"
import { inviteLink } from "@obsidion/wallet-features/invite/inviteLink"
import { useInvite } from "@obsidion/wallet-features/flows/invite/useInvite"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { BackupNudge } from "../../backupPasskey/BackupNudge/BackupNudge"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useAccountTotals } from "../accountTotals"
import { apyPercent } from "../../savings/EarningsCalculator"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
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
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import { SAVINGS_PATH, WALLET_PATH } from "../../../ui/navPaths"
import { AppMarks } from "../../../ui/AppMarks/AppMarks"
import { ChainStack } from "../../../ui/flow/ChainStack/ChainStack"
import { useCopy, useLinkSharing } from "../../../ui/hooks"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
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
  const session = useSession()
  const guard = useActionGuard(session, useDemoMode().active())
  const { database, device } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const { feed } = useActivityHost()
  const totals = useAccountTotals(feed)
  const savings = useSavings(session)
  const fresh = useFreshAddressAvailable(session) === true
  const withdrawChains = useWithdrawChains()
  const claimPending = useNameClaimPending(session)
  const [moving, setMoving] = useState(false)
  const apy = selectSavingsRate(savings, feed.arriving.savingsInto)
  const phone = usePhoneLayout()
  const { code: inviteCode } = useInvite(session)
  const inviteUrl = inviteCode && `https://${inviteLink(inviteCode, location.hostname)}`
  const { copied: inviteCopied, copy: copyInvite } = useCopy()
  // Share falls back to the clipboard where the Web Share API is absent, and says so.
  const { copied: inviteShared, share: shareInvite } = useLinkSharing(inviteUrl, copy.invite.title)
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
    // Desktop reaches Withdraw from Payments and the side navigation; a phone keeps it on the hero.
    ...(phone
      ? [
          {
            title: copy.actions.withdraw,
            icon: "expand-right-line",
            onClick: () => guard("withdraw", () => navigate("/withdraw")),
          },
        ]
      : []),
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
          <div className={styles.lead}>
            <BalanceHeroCard
              {...splitCents(total ?? "")}
              loading={total === undefined}
              busy={totals.busy}
              amountTestId="portfolio-total"
              caption={copy.totalCaption}
              actions={actions}
            >
              <UpgradeBanner />
              <BackupNudge />
              {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
              <MovedAccountLine />
            </BalanceHeroCard>
            {inviteUrl && (
              <InviteCard
                title={copy.invite.title}
                body={copy.invite.body}
                copyLabel={inviteCopied ? copy.invite.copied : copy.invite.copy}
                shareLabel={inviteShared ? copy.invite.shared : copy.invite.share}
                onCopy={() => void copyInvite(inviteUrl)}
                onShare={() => void shareInvite()}
              />
            )}
          </div>
          <section className={styles.section}>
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
