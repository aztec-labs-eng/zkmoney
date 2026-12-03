import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  CountBadge,
  EmptyState,
  EntryTiles,
  LiquidGlassPill,
  MenuList,
  MenuListRow,
  PageHeader,
  PrimaryGradientButton,
  ProgressSpinner,
  Section,
  SectionHeader,
  Spinner,
} from "@obsidion/web-ds"
import { selectHome, selectRequests } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useOpenDeposit } from "../../deposit/useOpenDeposit"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { InviteRow } from "../../invite/InviteRow/InviteRow"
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
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { DepositArt } from "../../parts/DepositArt"
import { customEndpointsLabel } from "../../parts/EndpointsModal"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../parts/format"
import { ACTIVITY_PATH } from "../../shell/navPaths"
import { ActivityFeedEntry } from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { useVaultFaces } from "../../savings/vaultFaces"
import { isOutstandingLink } from "../../paylink/unclaimedLink"
import { PAYLINKS_PATH } from "../../paylink/PaylinksScreen/PaylinksScreen"
import { fmt } from "../../../lib/fmt"
import { BalanceHero } from "../../portfolio/BalanceHero/BalanceHero"
import copy from "./WalletScreen.copy"
import styles from "./WalletScreen.module.css"

/** Rows each section shows before its "View all". */
const PREVIEW_ROWS = 3

/** The spending account: its balance and actions, the invite link, recent transactions, then the ways into Requests and Paylinks. */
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
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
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
  const claimPending = useNameClaimPending(session)
  const { feed, movePrice } = useActivityHost()
  const { hydrated, requestsUnavailable } = feed
  const totals = useAccountTotals(feed)
  const others = useNonContactInbox().requests.length
  const { receivedCount } = selectRequests(feed, others)
  const unclaimedLinks = feed.items.filter(isOutstandingLink).length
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
  const toDeposit = useOpenDeposit()
  const openDeposit = () => guard("deposit", () => toDeposit())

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
        <BalanceHero
          figure={figure}
          loading={!hidden && !known}
          busy={syncing || updating}
          amountTestId="wallet-balance"
          caption={copy.caption}
        >
          <UpgradeBanner />
          {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
          <MovedAccountLine />
        </BalanceHero>
        <InviteRow />
        {hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
        {/* Until the account is upgraded, the upgrade still moves these funds. */}
        {hydrated && lock.state === "released" && (
          <OldVersionLeftoversNotice left={oldVersionLeft} />
        )}
        <Section>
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
              {transactions.length === 0 && <EmptyState body={copy.noTransactions} />}
            </div>
          )}
        </Section>
        <EntryTiles>
          <MenuList ariaLabel={copy.requests.title}>
            <MenuListRow
              icon="arrow-up-down-line"
              title={copy.requests.title}
              subtitle={copy.requests.body}
              value={receivedCount > 0 ? <CountBadge count={receivedCount} /> : undefined}
              wrap
              onClick={() => navigate(REQUESTS_PATH)}
              testId="wallet-requests"
            />
          </MenuList>
          <MenuList ariaLabel={copy.paylinks.title}>
            <MenuListRow
              icon="link"
              title={copy.paylinks.title}
              subtitle={copy.paylinks.body}
              value={unclaimedLinks > 0 ? <CountBadge count={unclaimedLinks} /> : undefined}
              wrap
              onClick={() => navigate(PAYLINKS_PATH)}
              testId="wallet-paylinks"
            />
          </MenuList>
        </EntryTiles>
      </div>
      <ClaimLinkPrompt />
    </>
  )
}
