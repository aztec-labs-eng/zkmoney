import { useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  BalanceHeroCard,
  InviteCard,
  LiquidGlassPill,
  PageHeader,
  PrimaryGradientButton,
  ProgressSpinner,
  SectionHeader,
  SegmentedControl,
  Spinner,
  type HomeQuickAction,
} from "@obsidion/web-ds"
import { selectHome, selectRequests } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useActionGuard } from "@obsidion/wallet-features/flows/useActionGate"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { BackupNudge } from "../../backupPasskey/BackupNudge/BackupNudge"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { inviteLink } from "@obsidion/wallet-features/invite/inviteLink"
import { useInvite } from "@obsidion/wallet-features/flows/invite/useInvite"
import { useOldVersionHoldings } from "@obsidion/wallet-features/flows/migration/useOldVersionHoldings"
import { OldVersionLeftoversNotice } from "../../migration/OldVersionLeftoversNotice"
import { oldVersionLeftovers } from "@obsidion/wallet-features/flows/migration/oldVersionLeftovers"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { useAccountTotals } from "../../portfolio/accountTotals"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { useNonContactInbox } from "../../requests/NonContactRequestsScreen"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityRow } from "../../../ui/activity/ActivityRow/ActivityRow"
import { DepositArt } from "../../../ui/DepositArt"
import { customEndpointsLabel } from "../../../ui/EndpointsModal"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import { useLinkSharing } from "../../../ui/hooks"
import { ACTIVITY_PATH } from "../../../ui/navPaths"
import { ActivityListSkeleton } from "../../../ui/Skeletons"
import {
  ActivityFeedEntry,
  RequestFeedEntry,
} from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { useVaultFaces } from "../../savings/vaultFaces"
import { fmt } from "../../../lib/fmt"
import copy from "./WalletScreen.copy"
import styles from "./WalletScreen.module.css"

/** Rows each section shows before its "View all". */
const PREVIEW_ROWS = 3

/** A dollar figure split at its cents, as the hero sets them. */
const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

type RequestBox = "received" | "sent"

/** The spending account: its balance and actions, the invite link, recent transactions and requests. */
export function WalletScreen() {
  return (
    <ActivityDetailHost>
      <Wallet />
    </ActivityDetailHost>
  )
}

function Wallet() {
  const navigate = useNavigate()
  const session = useSession()
  const guard = useActionGuard(session, session.page.demo.active())
  const { database, device, identity, page } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const balance = useStore(session.balances.view)
  const networkId = useStore(page.networkId)
  const lock = useUpgradeLock(
    session,
    useStore(identity, (s) => s.value?.address),
    session.page.demo.active(),
  )
  const oldHoldings = useOldVersionHoldings(session, session.page.demo.active())
  const savings = useSavings(session)
  const claimPending = useNameClaimPending(session)
  const [moving, setMoving] = useState(false)
  const [box, setBox] = useState<RequestBox>("received")
  const { code: inviteCode } = useInvite(session)
  const inviteUrl = inviteCode && `https://${inviteLink(inviteCode, location.hostname)}`
  const {
    copied: inviteCopied,
    copy: copyInvite,
    share: shareInvite,
  } = useLinkSharing(inviteUrl, copy.invite.title)
  const { feed, movePrice } = useActivityHost()
  const { hydrated, requestsUnavailable } = feed
  const totals = useAccountTotals(feed)
  const others = useNonContactInbox().requests.length
  const requests = selectRequests(feed, others)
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
    !frozen &&
    !oldHoldings.pending &&
    oldHoldings.total === 0n
  const openDeposit = () => guard("deposit", () => navigate("/deposit"))
  const visibleRequests = (box === "received" ? requests.received : requests.sent).slice(
    0,
    PREVIEW_ROWS,
  )

  const actions: HomeQuickAction[] = [
    { title: copy.actions.deposit, icon: "arrow-down-line", onClick: openDeposit },
    {
      title: copy.actions.request,
      icon: "arrow-left-down-line",
      onClick: () => guard("receive", () => navigate("/receive")),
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
          caption={copy.caption}
          actions={actions}
        >
          <UpgradeBanner />
          <BackupNudge />
          {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
          <MovedAccountLine />
        </BalanceHeroCard>
        {inviteCode && (
          <InviteCard
            layout="row"
            title={copy.invite.title}
            body={copy.invite.body}
            link={inviteLink(inviteCode, location.hostname)}
            copyLabel={inviteCopied ? copy.invite.copied : copy.invite.copy}
            onCopy={() => void copyInvite()}
            shareLabel={copy.invite.share}
            onShare={() => void shareInvite()}
          />
        )}
        {hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
        {/* Until the account is upgraded, the upgrade still moves these funds. */}
        {hydrated && lock.state === "released" && (
          <OldVersionLeftoversNotice left={oldVersionLeft} />
        )}
        <section className={styles.section}>
          <SectionHeader
            title={copy.transactions}
            action={
              empty ? undefined : { label: copy.viewAll, onClick: () => navigate(ACTIVITY_PATH) }
            }
          />
          {!hydrated ? (
            <ActivityFeedSkeleton rows={PREVIEW_ROWS} label={false} />
          ) : empty ? (
            <div className={styles.cta}>
              <DepositArt />
              <PrimaryGradientButton title={copy.depositFunds} onClick={openDeposit} />
            </div>
          ) : (
            <div className={styles.rows}>
              {transactions.slice(0, PREVIEW_ROWS).map((item) => (
                <ActivityFeedEntry
                  key={item.id}
                  item={item}
                  source={{ vaults: vaultNames, config: page.config, ensNames: page.chain.ensName }}
                />
              ))}
              {transactions.length === 0 && (
                <span className={styles.empty}>{copy.noTransactions}</span>
              )}
            </div>
          )}
        </section>
        <section className={styles.section}>
          <SectionHeader
            title={copy.requests.title}
            accessory={
              <SegmentedControl
                ariaLabel={copy.requests.title}
                options={[
                  { value: "received", label: copy.requests.received },
                  { value: "sent", label: copy.requests.sent },
                ]}
                value={box}
                onChange={setBox}
              />
            }
            action={{ label: copy.viewAll, onClick: () => navigate(REQUESTS_PATH) }}
          />
          {!hydrated ? (
            <ActivityListSkeleton rows={2} />
          ) : (
            <div className={styles.rows}>
              {visibleRequests.map((item) =>
                item.kind === "request" ? (
                  <RequestFeedEntry key={item.id} item={item} />
                ) : (
                  <ActivityRow key={item.id} item={item} />
                ),
              )}
              {visibleRequests.length === 0 && (
                <span className={styles.empty}>
                  {box === "received" ? copy.requests.emptyReceived : copy.requests.emptySent}
                </span>
              )}
            </div>
          )}
        </section>
      </div>
      <ClaimLinkPrompt />
      {moving && <MoveFundsSheet direction="in" onClose={() => setMoving(false)} />}
    </>
  )
}
