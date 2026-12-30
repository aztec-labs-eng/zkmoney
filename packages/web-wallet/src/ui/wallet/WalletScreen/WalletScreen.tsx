import { useNavigate } from "react-router-dom"
import {
  ActivityFeedSkeleton,
  CountBadge,
  EntryTiles,
  LiquidGlassPill,
  MenuList,
  MenuListRow,
  PageHeader,
  Section,
  SectionHeader,
  RowGroup,
} from "@obsidion/web-ds"
import { selectRequests } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { InviteRow } from "../../invite/InviteRow/InviteRow"
import { OldVersionLeftoversNotice } from "../../migration/OldVersionLeftoversNotice"
import { oldVersionLeftovers } from "@obsidion/wallet-features/flows/migration/oldVersionLeftovers"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { selectWalletPreview } from "@obsidion/wallet-features/flows/activity/activityView"
import { useInvestingAssets } from "@obsidion/wallet-features/flows/invest/useInvest"
import { ActivityUnreadNotice } from "../../activity/ActivityUnreadNotice/ActivityUnreadNotice"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { LandingNotices } from "../../onboarding/LandingNotices/LandingNotices"
import { ClaimLinkPrompt } from "../../paylink/ClaimLinkPrompt/ClaimLinkPrompt"
import { useAccountTotals } from "../../portfolio/accountTotals"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { customEndpointsLabel } from "../../parts/EndpointsModal"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../parts/format"
import { ACTIVITY_PATH, PAYLINKS_PATH } from "../../shell/navPaths"
import { ActivityFeedEntry } from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { useVaultFaces } from "../../savings/vaultFaces"
import { isOutstandingLink } from "@obsidion/wallet-features/flows/paylink/unclaimedLink"
import { BalanceHero } from "../../portfolio/BalanceHero/BalanceHero"
import entryTilesCopy from "@obsidion/wallet-features/activity/EntryTiles/EntryTiles.copy"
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
  const { database, device, identity, page } = session
  const hidden = useStore(device, (s) => s.hideBalances)
  const networkId = useStore(page.networkId)
  const lock = useUpgradeLock(
    session,
    useStore(identity, (s) => s.value?.address),
    session.page.demo.active(),
  )
  const claimPending = useNameClaimPending(session)
  const { feed, movePrice } = useActivityHost()
  const { hydrated, requestsUnavailable } = feed
  const totals = useAccountTotals(feed)
  // Requests from contacts only: the count leaves out sent requests and the non-contact inbox.
  const receivedCount = selectRequests(feed).received.length
  const unclaimedLinks = feed.items.filter(isOutstandingLink).length
  const investing = useInvestingAssets(session)
  const transactions = selectWalletPreview(feed, investing)
  const vaultNames = useVaultFaces()
  const oldVersionLeft = oldVersionLeftovers({
    moves: feed.savings.items.map((item) => item.move),
    items: feed.items,
    price: movePrice,
    network: networkId,
  })
  const customEndpoints = customEndpointsLabel(page.config.endpoints)

  const main = totals.main
  const figure = hidden
    ? HIDDEN_BALANCE
    : main.value === undefined
    ? ""
    : usdAtomicFloor(main.value)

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
            customEndpoints && (
              <span className={styles.status}>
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
              </span>
            )
          }
        />
        <BalanceHero
          figure={figure}
          loading={!hidden && main.state === "unknown"}
          busy={!hidden && main.state === "provisional"}
          amountTestId="wallet-balance"
          caption={copy.caption}
        >
          <UpgradeBanner />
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
            action={{
              label: copy.viewAll,
              onClick: () => navigate(`${ACTIVITY_PATH}?account=wallet`),
            }}
          />
          {hydrated && investing.status === "failed" ? (
            <ActivityUnreadNotice retry={page.chain.spotHoldings.refresh} />
          ) : !transactions ? (
            <ActivityFeedSkeleton rows={PREVIEW_ROWS} label={false} />
          ) : (
            <RowGroup>
              {transactions.slice(0, PREVIEW_ROWS).map((item) => (
                <ActivityFeedEntry
                  key={item.id}
                  item={item}
                  source={{
                    vaults: vaultNames,
                    config: page.config,
                    ensNames: page.chain.ensName,
                  }}
                />
              ))}
            </RowGroup>
          )}
        </Section>
        <EntryTiles>
          <MenuList ariaLabel={entryTilesCopy.requests.title}>
            <MenuListRow
              icon="arrows-down-up"
              title={entryTilesCopy.requests.title}
              subtitle={entryTilesCopy.requests.subtitle}
              value={receivedCount > 0 ? <CountBadge count={receivedCount} /> : undefined}
              wrap
              onClick={() => navigate(REQUESTS_PATH)}
              testId="wallet-requests"
            />
          </MenuList>
          <MenuList ariaLabel={entryTilesCopy.paylinks.title}>
            <MenuListRow
              icon="link"
              title={entryTilesCopy.paylinks.title}
              subtitle={entryTilesCopy.paylinks.subtitle}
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
