import { useState, useRef } from "react"
import {
  Icon,
  LiquidGlassPill,
  PrimaryGradientButton,
  ProgressSpinner,
  RatePill,
  Spinner,
} from "@obsidion/web-ds"
import {
  moveInLine,
  peekClaimStash,
  type SavingsDirection,
  type SavingsLine,
  savingsTotal,
  selectEarnedPending,
  selectHome,
  selectHomeMain,
  selectOfferedRate,
  selectSavingsRate,
  selectVaultSwappable,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useLocation, useNavigate } from "react-router-dom"
import { DepositArt } from "../../parts/DepositArt"
import { HighGasNotice, HighL2FeeNotice } from "../../fees/HighGasNotice/HighGasNotice"
import { PhoneIcon } from "../../parts/PhoneIcon"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { LostRegistrationNoticeCard } from "../../onboarding/LostRegistrationNoticeCard/LostRegistrationNoticeCard"
import { inviteLink } from "@obsidion/wallet-features/invite/inviteLink"
import { useInvite } from "@obsidion/wallet-features/flows/invite/useInvite"
import { RegisterNameCard } from "../../onboarding/SecureNameNoticeCard/SecureNameNoticeCard"
import { ActivationHome } from "../../onboarding/ActivationHome/ActivationHome"
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { backupPasskeySettingsEnabled } from "../../../config/features"
import { useSession } from "../../../session/session"
import { tabStash } from "../../../platform/storage/tabStash"
import { ClaimLinkSheet } from "../../paylink/ClaimLinkSheet/ClaimLinkSheet"
import { AccountSwitcher } from "../AccountSwitcher/AccountSwitcher"
import { EarningsCalculatorSheet, apyPercent } from "../../savings/EarningsCalculator"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import { SavingsArt } from "../../savings/SavingsArt"
import { SavingsCards } from "../../savings/SavingsCards/SavingsCards"
import { VaultDetails } from "../../savings/VaultDetails/VaultDetails"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import { useDepositOffered } from "@obsidion/wallet-features/flows/verified/useCredential"
import { useVerified } from "@obsidion/wallet-features/flows/verified/useVerified"
import {
  selectTotal,
  selectVerifiedShown,
  verifiedAtMainDecimals,
} from "@obsidion/wallet-features/flows/verified/verifiedFigures"
import {
  ACCOUNT_PATH,
  activityPath,
  selectAccount,
  selectAccounts,
  type WalletAccount,
} from "@obsidion/wallet-features/verified/walletAccount"
import type { SavingsEstimate } from "@obsidion/front-core"
import { ESTIMATE_TITLE, splitTicking } from "@obsidion/wallet-features/savings/tickingFigure"
import { useSavingsEstimate } from "@obsidion/wallet-features/flows/savings/useSavingsEstimate"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../parts/format"
import { savePrefs } from "../../../platform/storage/deviceKeys"
import { BalanceSkeleton } from "../../parts/Skeletons"
import { customEndpointsLabel } from "../../parts/EndpointsModal"
import { HomeActions, type HomeAction } from "../HomeActions"
import { HomeTransactions } from "../HomeTransactions/HomeTransactions"
import { CredentialRow } from "../../verified/CredentialRow/CredentialRow"
import { VerifiedDepositScreen } from "../../deposit/VerifiedDepositScreen/VerifiedDepositScreen"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityRow, SavingsActivityRow } from "../../activity/ActivityRow/ActivityRow"
import earnCoin from "../../../assets/home/earn-coin.webp"
import gift from "../../../assets/home/gift.webp"
import { UpgradeBanner } from "../../migration/UpgradeIntro"
import { RotationApprovalLine } from "../../backupPasskey/RotationApprovalLine"
import { MovedAccountLine } from "../../identity/MovedAccountLine/MovedAccountLine"
import { useOldVersionHoldings } from "@obsidion/wallet-features/flows/migration/useOldVersionHoldings"
import { OldVersionLeftoversNotice } from "../../migration/OldVersionLeftoversNotice"
import { oldVersionLeftovers } from "@obsidion/wallet-features/flows/migration/oldVersionLeftovers"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { useDemoMode } from "../../../dev/demoFlag"
import iosApp from "../../../assets/home/ios-app.webp"
import quickFresh from "../../../assets/home/quick-fresh.webp"
import quickPaylink from "../../../assets/home/quick-paylink.webp"
import shareTag from "../../../assets/home/share-tag.webp"
import { useFreshAddressAvailable } from "@obsidion/wallet-features/flows/withdraw/useSwapAvailability"
import type { WithdrawLocationState } from "../../../session/routeStates"
import { useCopy, useLinkSharing } from "../../parts/hooks"
import styles from "./HomeScreen.module.css"
import copy from "./HomeScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useDomLayoutEffect } from "../../parts/useDomEffect"

/**
 * Home. Reached through the identity and unlock gates. Balance comes from
 * the session's balances. Where a savings deployment or a Verified account exists the card switches
 * between Main and them; `/savings` is Home on the Savings account, with its cards under the card,
 * and `/verified` is Home on the Verified account.
 */
const QUICK_SLIDES = [
  {
    id: "fresh",
    label: copy.quick.fresh.label,
    title: copy.quick.fresh.title,
    body: copy.quick.fresh.body,
    className: styles.quickSlideFresh,
    art: quickFresh,
    path: "/withdraw",
    state: { withdraw: {} } satisfies WithdrawLocationState,
    action: "withdraw" as const,
  },
  {
    id: "paylink",
    label: copy.quick.paylink.label,
    title: copy.quick.paylink.title,
    body: copy.quick.paylink.body,
    className: styles.quickSlidePaylink,
    art: quickPaylink,
    path: "/links/new",
    action: "link" as const,
  },
]

/** The rail's promo slides, one per view. The row scrolls natively; the arrows only move it. */
function QuickActions() {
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
  const row = useRef<HTMLDivElement>(null)
  const fresh = useFreshAddressAvailable(session) === true
  const savings = useSavings(session)
  const apy = selectOfferedRate(savings)
  const slides = [
    ...(savings.available
      ? [
          {
            id: "savings",
            label: copy.quick.savings.label,
            title:
              apy === undefined
                ? copy.quick.savings.title
                : fmt(copy.quick.savings.titleApy, { apy: apyPercent(apy) }),
            body: copy.quick.savings.body,
            className: styles.quickSlideSavings,
            art: earnCoin,
            path: "/savings",
          },
        ]
      : []),
    ...QUICK_SLIDES.filter((slide) => slide.id !== "fresh" || fresh),
  ]
  const paged = slides.length > 1
  // Savings and the fresh-address slide arrive after first paint, ahead of the paylink slide the
  // row snapped to; Chromium then re-snaps to that same slide, which is now the last. Lead with
  // the first slide whenever the set changes.
  const slideSet = slides.map((slide) => slide.id).join()
  useDomLayoutEffect(() => {
    if (row.current) row.current.scrollLeft = 0
  }, [slideSet])
  const scrollRow = (views: number) =>
    row.current?.scrollBy({ left: views * row.current.clientWidth, behavior: "smooth" })

  return (
    <div className={styles.quick}>
      <div className={styles.quickHead}>
        <span>{copy.quick.title}</span>
        {paged && (
          <span className="ww-quick__arrows">
            <button
              type="button"
              className="zkm-btn-reset"
              aria-label={copy.quick.back}
              onClick={() => scrollRow(-1)}
            >
              <Icon name="chevron-right" size={8.5} color="var(--ink)" />
            </button>
            <button
              type="button"
              className="zkm-btn-reset"
              aria-label={copy.quick.forward}
              onClick={() => scrollRow(1)}
            >
              <Icon name="chevron-right" size={8.5} color="var(--ink)" />
            </button>
          </span>
        )}
      </div>
      <div className={styles.quickSlides} ref={row}>
        {slides.map((slide, i) => (
          <button
            key={slide.id}
            type="button"
            className={`zkm-btn-reset ww-banner ${styles.quickSlide} ${slide.className}`}
            aria-label={slide.label}
            onClick={() => {
              const go = () =>
                navigate(slide.path, { state: "state" in slide ? slide.state : null })
              if ("action" in slide) guard(slide.action, go)
              else go()
            }}
          >
            <span className="ww-banner__text">
              <span className="ww-banner__title">{slide.title}</span>
              <span className="ww-banner__body">{slide.body}</span>
            </span>
            {paged && (
              <span className={styles.quickStepper}>
                <span className={styles.quickTrack}>
                  <span style={{ width: `${(100 * (i + 1)) / slides.length}%` }} />
                </span>
                {i + 1}/{slides.length}
              </span>
            )}
            <img src={slide.art} alt="" />
          </button>
        ))}
      </div>
    </div>
  )
}

/** Stays up while any endpoint is not the default; leads to where the endpoints are set. */
function CustomEndpointsPill({
  label,
  onOpenSettings,
}: {
  label: string
  onOpenSettings: () => void
}) {
  return (
    <button
      type="button"
      className="zkm-btn-reset"
      style={{ textDecoration: "none" }}
      onClick={onOpenSettings}
    >
      <LiquidGlassPill label={label} icon="settings" iconLeading labelFontSize={12} />
    </button>
  )
}

/**
 * A Savings figure carried to now at its lines' rates, its small digits ticking (more of them on a
 * small balance); the tick re-renders only this. `at` picks the figure from the estimate.
 */
function TickingUsd({
  savings,
  at,
}: {
  savings: SavingsLine
  at: (estimate: SavingsEstimate) => bigint | undefined
}) {
  const session = useSession()
  const estimate = useSavingsEstimate(session, savings, true)
  const value = at(estimate)
  if (value === undefined) return null
  if (!estimate.ticking) return <>{usdAtomicFloor(value)}</>
  const { whole, ticking } = splitTicking(value)
  return (
    <>
      {whole}
      <small aria-hidden title={ESTIMATE_TITLE}>
        {ticking}
      </small>
    </>
  )
}

export function HomeScreen() {
  return (
    <ActivityDetailHost>
      <Home />
    </ActivityDetailHost>
  )
}

function Home() {
  const { identity } = useSession()
  const networkId = useStore(useSession().page.networkId)
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const [inviteOpen, setInviteOpen] = useState(true)
  const { code: inviteCode } = useInvite(useSession())
  const inviteText = inviteCode && inviteLink(inviteCode, location.hostname)
  const inviteUrl = inviteText && `https://${inviteText}`
  const { copied: inviteCopied, copy: copyInvite } = useCopy(useSession().page)
  // Share falls back to the clipboard where the Web Share API is absent, and says so.
  const { copied: inviteShared, share: shareInvite } = useLinkSharing(
    useSession().page,
    inviteUrl,
    copy.invite.title,
  )

  const balance = useStore(useSession().balances.view)
  // A first look at what old versions hold, with nothing recorded yet, could only show too little.
  const oldHoldings = useOldVersionHoldings(useSession(), useDemoMode().active())
  const address = useStore(identity, (s) => s.value?.address)
  const lock = useUpgradeLock(useSession(), address, useDemoMode().active())
  // Held, Main stays at what the upgrade will land, with nothing from the new version.
  const frozen = lock.state === "held"
  const savingsFrozen = frozen && lock.savings !== undefined
  const session = useSession()
  const { database, device, vaultSwapTargets } = session
  const hideBal = useStore(device, (s) => s.hideBalances)
  const savings = useSavings(session)
  const verified = useVerified(session)
  const depositOffered = useDepositOffered(session)
  const vaultSwappable = useStore(vaultSwapTargets, (targets) =>
    selectVaultSwappable(savings, targets),
  )
  const { pathname } = useLocation()
  const offered = { savings: savings.available, verified: verified !== null }
  const accounts = selectAccounts(offered)
  // The route picks the account, so the nav items and the Savings slide are shortcuts to this view.
  const account = selectAccount(pathname, offered)
  const setAccount = (next: WalletAccount) => navigate(ACCOUNT_PATH[next])
  const [sheet, setSheet] = useState<
    | SavingsDirection
    | { amount: string }
    | { vault: string }
    | { move: SavingsDirection; holdingId: string }
    | "calculator"
    | "verifiedDeposit"
    | null
  >(null)
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press
  const openMove = (direction: SavingsDirection, amount?: string) =>
    guard("savings", () =>
      setSheet(direction === "in" && amount !== undefined ? { amount } : direction),
    )
  const openVaultMove = (move: SavingsDirection, holdingId: string) =>
    guard("savings", () => setSheet({ move, holdingId }))
  const onSavings = account === "savings"
  const onVerified = account === "verified"
  const { feed, movePrice } = useActivityHost()
  const apy = selectSavingsRate(savings, feed.arriving.savingsInto)
  const apyLabel = apy === undefined ? undefined : fmt(copy.apy, { apy: apyPercent(apy) })
  const { arriving, upgradesLoaded, hydrated, requestsUnavailable } = feed
  const { items: savingsItems, hydrated: savingsHydrated } = feed.savings
  const { items: verifiedItems, hydrated: verifiedHydrated } = feed.verified
  // What old versions still hold that no balance here shows.
  const oldVersionLeft = oldVersionLeftovers({
    moves: savingsItems.map((item) => item.move),
    items: feed.items,
    price: movePrice,
    network: networkId,
  })
  // Funds on their way count where they land, flat: they neither tick nor earn until they arrive.
  const {
    shown: mainShown,
    known: mainKnown,
    updating: mainUpdating,
  } = selectHomeMain(balance, {
    arriving: arriving.main,
    lock: { checked: lock.checked, held: frozen, main: frozen ? lock.main : undefined },
    upgradesLoaded,
  })
  const mainText = hideBal
    ? HIDDEN_BALANCE
    : mainShown === undefined
    ? "—"
    : usdAtomicFloor(mainShown)
  // The last read figures; the ticking ones carry them to now in their own components.
  const estimate = useSavingsEstimate(session, savings, false)
  const savingsShown = savingsFrozen
    ? lock.savings
    : estimate.value === undefined
    ? undefined
    : estimate.value + arriving.savings
  const savingsValueText = savingsShown === undefined ? undefined : usdAtomicFloor(savingsShown)
  const verifiedShown = selectVerifiedShown(verified, arriving.verified)
  const totalValue = selectTotal([
    mainKnown ? mainShown : undefined,
    savings.available ? savingsShown : 0n,
    verifiedShown ? verifiedAtMainDecimals(verifiedShown) : 0n,
  ])
  const savingsText = hideBal ? HIDDEN_BALANCE : savingsValueText ?? "—"
  const verifiedText = hideBal
    ? HIDDEN_BALANCE
    : verifiedShown?.atomic === undefined
    ? "—"
    : usdAtomicFloor(verifiedShown.atomic, verifiedShown.decimals)
  // What every line's shares have earned: their value less what they cost.
  const { earned } = estimate
  // Figures still being read from the escrow runs: the slot says so instead of going blank.
  const calculating =
    estimate.value !== undefined && earned === undefined && selectEarnedPending(savings)
  const totalText = hideBal
    ? HIDDEN_BALANCE
    : totalValue === undefined
    ? "—"
    : usdAtomicFloor(totalValue)
  const balanceText = onVerified ? verifiedText : onSavings ? savingsText : mainText
  const balanceShown = onVerified
    ? verifiedShown?.atomic !== undefined
    : onSavings
    ? savingsFrozen || savings.hydrated
    : mainKnown
  // A device catching up can be short on either account: a rebuilt move's deposit lands in either.
  const syncing = balanceShown && balance.syncing
  const updating = !onSavings && !onVerified && mainUpdating
  const openDeposit = () => guard("deposit", () => navigate("/deposit"))
  // An inbound paylink stashed by /link — prompts until claimed or dismissed.
  const [claimFragment, setClaimFragment] = useState(() => peekClaimStash(tabStash))
  // An activation surface asked for the claim of a link that funds the pending name: its review
  // opens whatever the claim's state, as the place that reports it.
  const { claims, page } = session
  const requestedClaim = useStore(claims.state, (s) => s.requested)
  const shownClaim = requestedClaim ?? claimFragment
  const customEndpoints = customEndpointsLabel(page.config.endpoints)
  const { requests: requestItems, feed: feedItems } = selectHome(feed)

  const receive: HomeAction = {
    title: copy.actions.receive,
    icon: "arrow-down",
    phoneIcon: "arrow-down",
    run: () => guard("receive", () => navigate("/receive")),
  }
  const send: HomeAction = {
    title: copy.actions.send,
    icon: "send",
    phoneIcon: "send",
    run: () => guard("send", () => navigate("/send")),
  }
  const withdraw: HomeAction = {
    title: copy.actions.withdraw,
    icon: "tray-withdraw",
    phoneIcon: "tray-withdraw",
    run: () => guard("withdraw", () => navigate("/withdraw")),
  }
  const actions: HomeAction[] = onVerified
    ? depositOffered
      ? [
          {
            title: copy.depositFunds,
            icon: "coins",
            phoneIcon: "coins",
            run: () => setSheet("verifiedDeposit"),
          },
        ]
      : []
    : onSavings
    ? [
        {
          title: copy.actions.addToSavings,
          icon: "earn",
          phoneIcon: "earn",
          run: () => openMove("in"),
        },
        {
          title: vaultSwappable ? copy.actions.moveFunds : copy.actions.moveToMain,
          icon: "payments-arrows-horizontal",
          run: () => openMove("out"),
        },
      ]
    : phone
    ? [
        { title: copy.actions.deposit, icon: "coins", phoneIcon: "coins", run: openDeposit },
        receive,
        send,
        withdraw,
      ]
    : [
        { title: copy.actions.deposit, icon: "coins", phoneIcon: "coins", run: openDeposit },
        send,
        receive,
        withdraw,
      ]

  const claimPending = useNameClaimPending(session)
  const card = (
    <section className={styles.homeWallet}>
      <div className="ww-home__balance">
        <div className={styles.homeBalanceLabel}>
          {accounts.length > 1 ? (
            <AccountSwitcher
              selected={account}
              onSelect={setAccount}
              accounts={accounts}
              mainBalance={mainKnown ? mainText : "—"}
              savingsBalance={savingsText}
              verifiedBalance={verifiedText}
              total={totalText}
              apyLabel={apyLabel}
            />
          ) : (
            <span>{copy.balance}</span>
          )}
          <button
            type="button"
            className="zkm-btn-reset"
            aria-label={copy.toggleBalance}
            style={{ display: "inline-flex", color: "inherit" }}
            onClick={() => savePrefs(database, { hideBalances: String(!hideBal) })}
          >
            {phone && !hideBal ? (
              <PhoneIcon name="eye" size={18} />
            ) : (
              <Icon name={hideBal ? "eye-off" : "eye"} size={18} />
            )}
          </button>
          <span style={{ marginLeft: "auto", display: "inline-flex", gap: 8 }}>
            {syncing && (
              <LiquidGlassPill
                label={
                  balance.progress === null
                    ? copy.syncing
                    : fmt(copy.syncingProgress, { percent: Math.round(balance.progress * 100) })
                }
                customIcon={
                  balance.progress === null ? (
                    <Spinner size={12} color="currentColor" />
                  ) : (
                    <ProgressSpinner progress={balance.progress} size={12} color="currentColor" />
                  )
                }
                iconLeading
                labelFontSize={12}
              />
            )}
            {customEndpoints && (
              <CustomEndpointsPill
                label={customEndpoints}
                onOpenSettings={() => navigate("/settings")}
              />
            )}
          </span>
        </div>
        {!hideBal && !balanceShown ? (
          <BalanceSkeleton />
        ) : (
          <span
            className={`ww-home__balance-value${
              phone && balanceText.length > 12 ? ` ${styles.homeBalanceValueLong}` : ""
            }${syncing || updating ? " ww-home__balance-value--syncing" : ""}`}
            data-testid={
              onVerified ? "verified-balance" : onSavings ? "savings-balance" : "wallet-balance"
            }
            aria-busy={syncing || updating}
          >
            {onSavings && !hideBal && savingsValueText !== undefined && !savingsFrozen ? (
              <TickingUsd
                savings={savings}
                at={({ value }) => (value === undefined ? undefined : value + arriving.savings)}
              />
            ) : (
              balanceText
            )}
          </span>
        )}
        {onSavings && (apyLabel || (!hideBal && (earned !== undefined || calculating))) && (
          <div className={styles.homeBalanceMeta}>
            {apyLabel && <RatePill label={apyLabel} title={copy.apyTitle} />}
            {!hideBal && earned !== undefined && (
              <span className="ww-home__earned" title={copy.earnedTitle}>
                <b data-positive={earned > 0n || undefined}>
                  {earned > 0n ? "+" : ""}
                  {earned < 0n ? (
                    usdAtomicFloor(earned)
                  ) : (
                    <TickingUsd savings={savings} at={(now) => now.earned ?? earned} />
                  )}{" "}
                  {copy.earned}
                </b>
              </span>
            )}
            {!hideBal && earned === undefined && calculating && (
              <span className="ww-home__earned" title={copy.earnedTitle}>
                <b data-testid="earned-calculating">{copy.calculating}</b>
              </span>
            )}
          </div>
        )}
      </div>
      <UpgradeBanner />
      {!backupPasskeySettingsEnabled && <RotationApprovalLine />}
      <MovedAccountLine />
      {actions.length > 0 && <HomeActions actions={actions} phone={phone} />}
      {onVerified ? (
        <>
          <CredentialRow />
          <HomeTransactions
            items={verifiedItems}
            hydrated={verifiedHydrated}
            row={(item) => <ActivityRow item={item} />}
            onViewAll={() => navigate(activityPath("verified"))}
          />
        </>
      ) : onSavings ? (
        savingsHydrated && savingsItems.length === 0 ? (
          <div className={styles.homeCta}>
            <SavingsArt />
            <PrimaryGradientButton
              title={copy.actions.addToSavings}
              onClick={() => openMove("in")}
            />
          </div>
        ) : (
          <HomeTransactions
            items={savingsItems}
            hydrated={savingsHydrated}
            row={(item) => <SavingsActivityRow item={item} />}
            onViewAll={() => navigate(activityPath("savings"))}
          />
        )
      ) : (
        <>
          {hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
          {/* Until the account is upgraded, the upgrade still moves these funds. */}
          {hydrated && lock.state === "released" && (
            <OldVersionLeftoversNotice left={oldVersionLeft} />
          )}
          {hydrated &&
            requestItems.map((item) => (
              <div key={item.id} className={styles.homeRequest}>
                <ActivityRow item={item} />
              </div>
            ))}
          {/* Funds an upgrade still moves are the account's: no invitation to deposit over them. */}
          {hydrated &&
          feedItems.length === 0 &&
          !frozen &&
          !oldHoldings.pending &&
          oldHoldings.total === 0n ? (
            <div className={styles.homeCta}>
              <DepositArt />
              <PrimaryGradientButton title={copy.depositFunds} onClick={openDeposit} />
            </div>
          ) : (
            <HomeTransactions
              items={feedItems}
              hydrated={hydrated}
              row={(item) => <ActivityRow item={item} />}
              onViewAll={() => navigate(activityPath("main"))}
            />
          )}
        </>
      )}
    </section>
  )

  return (
    <>
      <HighL2FeeNotice />
      <HighGasNotice />
      <LostRegistrationNoticeCard />
      {!claimPending && <ActivationHome />}
      <RegisterNameCard />
      <div className={styles.home}>
        {claimPending ? (
          <ActivationHome />
        ) : onSavings ? (
          <div className={styles.savingsMain}>
            {card}
            <SavingsCards
              onVault={(vault) => setSheet({ vault })}
              onCalculator={() => setSheet("calculator")}
              vaultSwapping={feed.arriving.vaultSwapping}
            />
          </div>
        ) : (
          card
        )}

        {/* The onboarding takes the full width until the name is claimed. */}
        {!phone && !claimPending && (
          <aside className={styles.homeRail}>
            <QuickActions />

            <button
              type="button"
              className={`zkm-btn-reset ww-banner ${styles.bannerRow}`}
              onClick={() => guard("receive", () => navigate("/receive"))}
            >
              <img src={shareTag} alt="" />
              <span className="ww-banner__text">
                <span className="ww-banner__title">{copy.shareTag.title}</span>
                <span className="ww-banner__body">{copy.shareTag.body}</span>
              </span>
              <span className="ww-banner__chevron">
                <Icon name="chevron-right" size={8.5} color="var(--ink)" />
              </span>
            </button>

            {inviteOpen && inviteUrl && (
              <div className={styles.inviteCard}>
                <span className={styles.inviteCardTitle}>{copy.invite.title}</span>
                <button
                  type="button"
                  className={`zkm-btn-reset ${styles.inviteCardClose}`}
                  aria-label={copy.invite.dismiss}
                  onClick={() => setInviteOpen(false)}
                >
                  <Icon name="x" size={14} />
                </button>
                <img className={styles.inviteCardArt} src={gift} alt="" />
                <div className={styles.inviteCardField}>
                  <span>{copy.invite.referral}</span>
                  <code>{inviteText}</code>
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    aria-label={inviteCopied ? copy.invite.copied : copy.invite.copyReferral}
                    onClick={() => void copyInvite(inviteUrl)}
                  >
                    <Icon name={inviteCopied ? "check" : "copy"} size={16} />
                  </button>
                </div>
                <div className={styles.inviteCardButtons}>
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    onClick={() => void copyInvite(inviteUrl)}
                  >
                    {inviteCopied ? copy.invite.linkCopied : copy.invite.copyLink}
                  </button>
                  <button
                    type="button"
                    className="zkm-btn-reset"
                    onClick={() => void shareInvite()}
                  >
                    {inviteShared ? copy.invite.shared : copy.invite.share}
                    <Icon name="share-box" size={20} color="var(--ink)" />
                  </button>
                </div>
              </div>
            )}

            <div className={`ww-banner ${styles.bannerRow} ${styles.bannerIos}`}>
              <img src={iosApp} alt="" />
              <span className="ww-banner__text">
                <span className="ww-banner__title">{copy.ios.title}</span>
                <span className="ww-banner__body">{copy.ios.body}</span>
              </span>
            </div>
          </aside>
        )}
      </div>

      {shownClaim && (
        <ClaimLinkSheet
          key={shownClaim}
          fragment={shownClaim}
          requested={requestedClaim !== null}
          onDone={() => {
            claims.request(null)
            setClaimFragment(null)
          }}
          onReviewClosed={() => {
            setClaimFragment(shownClaim)
            claims.request(null)
          }}
        />
      )}
      {(sheet === "in" || sheet === "out") && (
        <MoveFundsSheet direction={sheet} onClose={() => setSheet(null)} />
      )}
      {sheet !== null && typeof sheet === "object" && "amount" in sheet && (
        <MoveFundsSheet
          direction="in"
          initialAmount={sheet.amount}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet !== null && typeof sheet === "object" && "vault" in sheet && (
        <VaultDetails
          holdingId={sheet.vault}
          onAdd={() => openVaultMove("in", sheet.vault)}
          onMoveOut={() => openVaultMove("out", sheet.vault)}
          onClose={() => setSheet(null)}
          vaultSwapping={feed.arriving.vaultSwapping}
        />
      )}
      {sheet !== null && typeof sheet === "object" && "move" in sheet && (
        <MoveFundsSheet
          direction={sheet.move}
          holdingId={sheet.holdingId}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "verifiedDeposit" && (
        <VerifiedDepositScreen
          onClose={() => setSheet(null)}
          onOpenActivity={() => navigate(activityPath("verified"))}
        />
      )}
      {sheet === "calculator" && (
        <EarningsCalculatorSheet
          // Unfunded, it assumes the rate of the vault its move goes to.
          apy={apy ?? moveInLine(savings)?.price?.rate}
          balances={{
            savings: savingsTotal(savings),
            main: balance.known ? balance.main?.atomic ?? 0n : undefined,
          }}
          onMove={(amount) => openMove("in", String(amount))}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  )
}
