import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  BalanceHeroCard,
  InviteCard,
  LiquidGlassPill,
  PageHeader,
  PillButton,
  PrimaryGradientButton,
  ProgressSpinner,
  SectionHeader,
  Spinner,
} from "@obsidion/web-ds"
import { selectHome, selectRequests, useStore } from "@obsidion/front-core"
import { useActionGuard } from "../../actionGate"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { BackupNudge } from "../../backupPasskey/BackupNudge/BackupNudge"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { inviteLink, useInvite } from "../../invite/useInvite"
import { useOldVersionHoldings } from "../../migration/oldVersionBalance"
import { OldVersionLeftoversNotice } from "../../migration/OldVersionLeftoversNotice"
import { oldVersionLeftovers } from "../../migration/oldVersionLeftovers"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { useUpgradeLock } from "../../migration/upgradeLock"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { useAccountTotals } from "../../portfolio/accountTotals"
import { useNameClaimPending } from "../../registration/openRegistration"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { useNonContactRequests } from "../../requests/useNonContactRequests"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { DepositArt } from "../../../ui/DepositArt"
import { customEndpointsLabel } from "../../../ui/EndpointsModal"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import { useLinkSharing } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { ACTIVITY_PATH } from "../../../ui/navPaths"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import {
  ActivityFeedEntry,
  RequestFeedEntry,
  useVaultFaces,
} from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { fmt } from "../../../lib/fmt"
import copy from "./WalletScreen.copy"
import styles from "./WalletScreen.module.css"

/** Rows the Activity list shows before its "View all". */
const PREVIEW_ROWS = 5

/** A dollar figure split at its cents, as the hero sets them. */
const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/** The spending account: its balance, New payment and Add funds, the invite link, and its activity. */
export function WalletScreen() {
  return (
    <ActivityDetailHost>
      <Wallet />
    </ActivityDetailHost>
  )
}

function Wallet() {
  const navigate = useNavigate()
  const guard = useActionGuard()
  const phone = usePhoneLayout()
  const session = useSession()
  const { database, device, identity, page } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const balance = useStore(session.balances.view)
  const networkId = useStore(page.networkId)
  const lock = useUpgradeLock(useStore(identity, (s) => s.value?.address))
  const oldHoldings = useOldVersionHoldings()
  const claimPending = useNameClaimPending()
  const [inviting, setInviting] = useState(false)
  const { code: inviteCode } = useInvite()
  const inviteUrl = inviteCode && `https://${inviteLink(inviteCode)}`
  const {
    copied: inviteCopied,
    copy: copyInvite,
    share: shareInvite,
  } = useLinkSharing(inviteUrl, copy.invite.title)
  const { feed, movePrice } = useActivityHost()
  const { hydrated, requestsUnavailable } = feed
  const totals = useAccountTotals(feed)
  const others = useNonContactRequests().requests.length
  // Requests made to the user lead, since each waits on them; then the account's own activity.
  const asked = selectRequests(feed, others).received
  const transactions = selectHome(feed).feed
  const vaultNames = useVaultFaces()
  const oldVersionLeft = oldVersionLeftovers({
    moves: feed.savings.items.map((item) => item.move),
    items: feed.items,
    price: movePrice,
    network: networkId,
  })
  const customEndpoints = customEndpointsLabel(page.config.endpoints)

  const { shown, known, updating } = totals.main
  const figure = hidden ? HIDDEN_BALANCE : shown === undefined ? "—" : usdAtomicFloor(shown)
  const syncing = known && balance.syncing
  const frozen = lock.state === "held"
  const empty =
    hydrated &&
    transactions.length === 0 &&
    asked.length === 0 &&
    !frozen &&
    !oldHoldings.pending &&
    oldHoldings.total === 0n
  const addFunds = () =>
    guard("deposit", () => navigate("/deposit", { state: { startDeposit: true } }))
  const shownAsked = asked.slice(0, PREVIEW_ROWS)
  const shownTransactions = transactions.slice(0, PREVIEW_ROWS - shownAsked.length)
  const inviteCard = {
    title: copy.invite.title,
    body: copy.invite.body,
    link: inviteCode ? inviteLink(inviteCode) : undefined,
    copyLabel: inviteCopied ? copy.invite.copied : copy.invite.copy,
    onCopy: () => void copyInvite(),
    shareLabel: copy.invite.share,
    onShare: () => void shareInvite(),
  }

  if (claimPending)
    return (
      <>
        <LandingNotices />
        <ActivationHome />
        <ClaimLinkPrompt />
      </>
    )

  return (
    <>
      <LandingNotices />
      <div className={styles.page} data-testid="wallet">
        <PageHeader
          title={copy.title}
          currency={copy.currency}
          hideBalance={{
            hidden,
            label: copy.toggleBalance,
            onToggle: () => void savePrefs(database, { hideBalances: String(!hidden) }),
          }}
          trailing={
            (syncing || customEndpoints) && (
              <span className={styles.status}>
                {syncing && (
                  <LiquidGlassPill
                    label={
                      balance.progress === null
                        ? copy.syncing
                        : fmt(copy.syncingProgress, {
                            percent: Math.round(balance.progress * 100),
                          })
                    }
                    customIcon={
                      balance.progress === null ? (
                        <Spinner size={12} color="currentColor" />
                      ) : (
                        <ProgressSpinner
                          progress={balance.progress}
                          size={12}
                          color="currentColor"
                        />
                      )
                    }
                    iconLeading
                    labelFontSize={12}
                  />
                )}
                {customEndpoints && (
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    onClick={() => navigate("/settings")}
                  >
                    <LiquidGlassPill
                      label={customEndpoints}
                      icon="settings"
                      iconLeading
                      labelFontSize={12}
                    />
                  </button>
                )}
              </span>
            )
          }
        />
        <BalanceHeroCard
          {...splitCents(figure)}
          loading={!hidden && !known}
          busy={syncing || updating}
          amountTestId="wallet-balance"
          buttons={[
            {
              label: copy.actions.newPayment,
              tone: "brand",
              testId: "wallet-new-payment",
              onClick: () => guard("send", () => navigate("/send")),
            },
            { label: copy.actions.addFunds, testId: "wallet-add-funds", onClick: addFunds },
          ]}
        >
          <UpgradeBanner />
          <BackupNudge />
          {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
          <MovedAccountLine />
        </BalanceHeroCard>
        {inviteCode &&
          (phone ? (
            <InviteCard {...inviteCard} layout="button" onOpen={() => setInviting(true)} />
          ) : (
            <InviteCard {...inviteCard} layout="row" shareIconOnly />
          ))}
        {hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
        {/* Until the account is upgraded, the upgrade still moves these funds. */}
        {hydrated && lock.state === "released" && (
          <OldVersionLeftoversNotice left={oldVersionLeft} />
        )}
        <section className={styles.section}>
          <SectionHeader title={copy.activity} />
          {!hydrated ? (
            <ActivityFeedSkeleton rows={PREVIEW_ROWS} label={false} />
          ) : empty ? (
            <div className={styles.cta}>
              <DepositArt />
              <PrimaryGradientButton title={copy.depositFunds} onClick={addFunds} />
            </div>
          ) : (
            <>
              <div className={styles.rows}>
                {shownAsked.map((item) =>
                  item.kind === "request" ? (
                    <RequestFeedEntry key={item.id} item={item} inline />
                  ) : null,
                )}
                {shownTransactions.map((item) => (
                  <ActivityFeedEntry key={item.id} item={item} vaults={vaultNames} />
                ))}
                {shownAsked.length + shownTransactions.length === 0 && (
                  <span className={styles.empty}>{copy.noTransactions}</span>
                )}
              </div>
              <span className={styles.viewAll}>
                <PillButton
                  label={copy.viewAll}
                  tone="ghost"
                  trailingIcon="arrow-right-s-line"
                  onClick={() => navigate(ACTIVITY_PATH)}
                />
              </span>
            </>
          )}
        </section>
      </div>
      <ClaimLinkPrompt />
      {inviting && (
        <Modal variant="bare" label={copy.invite.title} onClose={() => setInviting(false)}>
          <InviteCard
            {...inviteCard}
            layout="sheet"
            closeLabel={copy.invite.close}
            onClose={() => setInviting(false)}
          />
        </Modal>
      )}
    </>
  )
}
