import { useEffect, useState } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  Icon,
  LiquidGlassPill,
  PrimaryGradientButton,
  ProgressSpinner,
  Spinner,
} from "@obsidion/web-ds"
import {
  type SavingsDirection,
  savingsEarned,
  savingsEarningsPending,
  useBalance,
  useSavings,
} from "@obsidion/front-core"
import { useLocation, useNavigate } from "react-router-dom"
import { DepositArt } from "../DepositArt"
import { HighGasNotice } from "../HighGasNotice"
import { PhoneIcon } from "../PhoneIcon"
import { usePhoneLayout } from "../usePhoneLayout"
import { LostRegistrationNoticeCard } from "../../features/onboarding/LostRegistrationNoticeCard"
import { useRegistrationDepositOwed } from "../../features/onboarding/openRegistration"
import { openActivationPrompt } from "../../features/onboarding/activationPrompt"
import {
  RegisterNameCard,
  SecureNameNoticeCard,
} from "../../features/onboarding/SecureNameNoticeCard"
import { getConfig } from "../../config/env"
import { healRegistrationDeposits } from "../../features/onboarding/registrationDepositSeed"
import { peekClaimStash } from "../../features/paylink/claimStash"
import { takeClaimPromptRequest, useClaimPromptRequest } from "../../features/paylink/claimPrompt"
import { useClaimLinkFlow } from "../../features/paylink/useClaimLinkFlow"
import { AccountSwitcher, type SavingsAccount } from "../../features/savings/AccountSwitcher"
import { EarningsCalculatorSheet, apyPercent } from "../../features/savings/EarningsCalculator"
import { MoveFundsSheet } from "../../features/savings/MoveFundsSheet"
import { SavingsCards } from "../../features/savings/SavingsCards"
import {
  ESTIMATE_TITLE,
  splitTicking,
  useSavingsEstimate,
} from "../../features/savings/savingsEstimate"
import { RequestsUnavailableNotice } from "../../features/requests/RequestsUnavailableNotice"
import { usdAtomicFloor, usdBalance } from "../format"
import { useHideBalances } from "../prefs"
import { BalanceSkeleton } from "../Skeletons"
import { customEndpointsLabel } from "../EndpointsModal"
import { HomeActions, type HomeAction } from "./HomeActions"
import { HomeRail } from "./HomeRail"
import { HomeTransactions } from "./HomeTransactions"
import { useActivityEntries } from "./useActivityEntries"

/**
 * Home. Reached through the identity and unlock gates. Balance comes from
 * the shared front-core asset layer. Where a savings deployment exists the card switches between
 * Main and Savings; `/savings` is Home on the Savings account, with its cards under the card.
 */
const HIDDEN = "$••••••"
const EARNED_TITLE =
  "What your Savings balance is worth above what you added, at today's share price."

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

export function HomeScreen() {
  // Track registration deposits once their claim inputs are available.
  useEffect(() => {
    const timer = setTimeout(
      () => void healRegistrationDeposits(getConfig()).catch(() => {}),
      4_000,
    )
    return () => clearTimeout(timer)
  }, [])

  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const { walletBalance, balanceKnown, balanceSyncing, balanceSyncProgress } = useBalance()
  const [hideBal, setHideBal] = useHideBalances()
  const savings = useSavings()
  const { pathname } = useLocation()
  // The route picks the account, so the Savings nav item and slide are shortcuts to this view.
  const account: SavingsAccount = savings.available && pathname === "/savings" ? "savings" : "main"
  const setAccount = (next: SavingsAccount) => navigate(next === "savings" ? "/savings" : "/")
  const [sheet, setSheet] = useState<SavingsDirection | { amount?: string } | "calculator" | null>(
    null,
  )
  const openMove = (direction: SavingsDirection, amount?: string) =>
    setSheet(direction === "in" && amount !== undefined ? { amount } : direction)
  const onSavings = account === "savings"
  const apy = savings.position?.apy
  const apyLabel = apy === undefined ? undefined : `${apyPercent(apy)} APY`
  const mainText = hideBal ? HIDDEN : usdBalance(walletBalance)
  // Between reads the Savings value is carried to now at its rate; its small digits tick, more of them on a small balance.
  const estimate = useSavingsEstimate(savings.position, !hideBal)
  const figure = (value: bigint | undefined) =>
    value === undefined
      ? undefined
      : estimate.ticking
      ? splitTicking(value)
      : { whole: usdAtomicFloor(value), ticking: undefined }
  const savingsFigure = figure(estimate.value)
  const totalFigure = figure(
    estimate.value !== undefined && balanceKnown
      ? parseUnits(walletBalance, DEFAULT_DECIMALS) + estimate.value
      : undefined,
  )
  const digits = (f: typeof savingsFigure) =>
    f?.ticking ? (
      <small aria-hidden title={ESTIMATE_TITLE}>
        {f.ticking}
      </small>
    ) : null
  const {
    entries,
    savingsEntries,
    savingsHydrated,
    savingsLedger,
    hydrated,
    requestsUnavailable,
    detailModals,
  } = useActivityEntries()
  const savingsText = hideBal ? HIDDEN : savingsFigure?.whole ?? "—"
  // Earnings to date: the value (ticking when it ticks) plus what left, less what was put in.
  // Shown once the position's value is read, while there is a position or a counted move, and
  // only when every counted move has its figures.
  const earnable =
    savingsLedger !== undefined &&
    estimate.value !== undefined &&
    ((savings.position?.shares ?? 0n) > 0n || savingsLedger.counted > 0)
  const earned =
    earnable && savingsLedger && estimate.value !== undefined
      ? savingsEarned(savingsLedger, estimate.value)
      : undefined
  // A gain ticks like the balance, so a tiny one visibly moves; a loss reads plain.
  const earnedFigure =
    earned === undefined
      ? undefined
      : earned < 0n
      ? { whole: usdAtomicFloor(earned), ticking: undefined }
      : figure(earned)
  // Figures still being read from the escrow runs: the slot says so instead of going blank.
  const calculating =
    earnable && !!savingsLedger && earned === undefined && savingsEarningsPending(savingsLedger)
  // Nothing in the slot: the console says why, with every input, once per change.
  const hiddenKey =
    onSavings && !hideBal && !earnedFigure && !calculating
      ? [
          savings.hydrated,
          savings.position?.shares,
          savings.position?.value,
          estimate.value,
          savingsLedger?.counted,
          savingsLedger?.shares,
          savingsLedger?.putIn,
          savingsLedger?.takenOut,
          savingsLedger?.excluded.map((e) => `${e.withdrawalLocalId}:${e.reason}:${e.backfilling}`),
        ].join("|")
      : undefined
  useEffect(() => {
    if (hiddenKey === undefined) return
    console.info(
      `[savings] earnings hidden: hydrated=${savings.hydrated} position=${
        savings.position
          ? `${savings.position.shares} shares, value ${savings.position.value}`
          : "none"
      } estimate=${estimate.value ?? "none"} ledger=${
        savingsLedger
          ? `counted ${savingsLedger.counted}, shares ${savingsLedger.shares}, putIn ${
              savingsLedger.putIn
            }, takenOut ${savingsLedger.takenOut}, excluded [${savingsLedger.excluded
              .map(
                (e) =>
                  `${e.withdrawalLocalId} (${e.reason}${e.backfilling ? ", backfilling" : ""})`,
              )
              .join(", ")}]`
          : "not read yet"
      }`,
    )
    // Keyed on what the line would say, so it prints once per change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenKey])
  const totalText = hideBal ? HIDDEN : totalFigure?.whole ?? "—"
  const balanceText = onSavings ? savingsText : mainText
  const balanceShown = onSavings ? savings.hydrated : balanceKnown
  const syncing = !onSavings && balanceKnown && balanceSyncing
  // While the name waits for its deposit, every Deposit control raises the activation sheet the
  // shell hosts, since that deposit is the one the account needs first.
  const nameAwaitingDeposit = useRegistrationDepositOwed()
  const openDeposit = () => (nameAwaitingDeposit ? openActivationPrompt() : navigate("/deposit"))
  // An inbound paylink stashed by /link — prompts until claimed or dismissed.
  const [claimFragment, setClaimFragment] = useState(peekClaimStash)
  // An activation surface asked for the claim of a link that funds the pending name: its review
  // opens whatever the claim's state, as the place that reports it.
  const requestedClaim = useClaimPromptRequest()
  const [claimAsked, setClaimAsked] = useState(false)
  useEffect(() => {
    if (!requestedClaim) return
    setClaimFragment(takeClaimPromptRequest())
    setClaimAsked(true)
  }, [requestedClaim])
  const claim = useClaimLinkFlow(
    claimFragment,
    () => {
      setClaimFragment(null)
      setClaimAsked(false)
    },
    claimAsked,
  )
  const customEndpoints = customEndpointsLabel(getConfig().endpoints)
  const requestEntries = entries.filter((entry) => entry.incomingRequest)
  const feedEntries = entries.filter((entry) => !entry.incomingRequest)

  const receive: HomeAction = {
    title: "Receive",
    icon: "arrow-down",
    phoneIcon: "arrow-down",
    run: () => navigate("/receive"),
  }
  const send: HomeAction = {
    title: "Send",
    icon: "send",
    phoneIcon: "send",
    run: () => navigate("/send"),
  }
  const withdraw: HomeAction = {
    title: "Withdraw",
    icon: "tray-withdraw",
    phoneIcon: "tray-withdraw",
    run: () => navigate("/withdraw"),
  }
  const actions: HomeAction[] = onSavings
    ? [
        { title: "Add funds", icon: "receive", phoneIcon: "arrow-down", run: () => setSheet("in") },
        { title: "Move to Main", icon: "payments-arrows-horizontal", run: () => setSheet("out") },
        { title: "Calculator", icon: "calculator", run: () => setSheet("calculator") },
      ]
    : savings.available
    ? [
        { ...receive, icon: "receive" },
        send,
        { title: "Save", icon: "earn", run: () => setSheet("in") },
        withdraw,
      ]
    : phone
    ? [
        { title: "Deposit", icon: "coins", phoneIcon: "coins", run: openDeposit },
        receive,
        send,
        withdraw,
      ]
    : [
        { title: "Deposit", icon: "coins", phoneIcon: "coins", run: openDeposit },
        send,
        receive,
        withdraw,
      ]

  const card = (
    <section className="ww-home__wallet">
      <div className="ww-home__balance">
        <div className="ww-home__balance-label">
          {savings.available ? (
            <AccountSwitcher
              selected={account}
              onSelect={setAccount}
              mainBalance={balanceKnown ? mainText : "—"}
              savingsBalance={
                <>
                  {savingsText}
                  {!hideBal && digits(savingsFigure)}
                </>
              }
              total={
                <>
                  {totalText}
                  {!hideBal && digits(totalFigure)}
                </>
              }
              apyLabel={apyLabel}
            />
          ) : (
            <span>Balance</span>
          )}
          <button
            type="button"
            className="zkm-btn-reset"
            aria-label="Toggle balance visibility"
            style={{ display: "inline-flex", color: "inherit" }}
            onClick={() => setHideBal(!hideBal)}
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
                  balanceSyncProgress === null
                    ? "Syncing deposits"
                    : `Syncing deposits - ${Math.round(balanceSyncProgress * 100)}%`
                }
                customIcon={
                  balanceSyncProgress === null ? (
                    <Spinner size={12} color="currentColor" />
                  ) : (
                    <ProgressSpinner
                      progress={balanceSyncProgress}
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
              phone && balanceText.length > 12 ? " ww-home__balance-value--long" : ""
            }${syncing ? " ww-home__balance-value--syncing" : ""}`}
            data-testid={onSavings ? "savings-balance" : "wallet-balance"}
            aria-busy={syncing}
          >
            {balanceText}
            {onSavings && !hideBal && digits(savingsFigure)}
          </span>
        )}
        {onSavings && (apyLabel || (!hideBal && (earnedFigure || calculating))) && (
          <div className="ww-home__balance-meta">
            {apyLabel && (
              <span
                className="ww-pill ww-pill--green"
                title="Current APY. The rate is variable and set by Sky."
              >
                {apyLabel}
              </span>
            )}
            {!hideBal && earnedFigure && earned !== undefined && (
              <span className="ww-earn-hero__rewards" title={EARNED_TITLE}>
                <b data-positive={earned > 0n || undefined}>
                  {earned > 0n ? "+" : ""}
                  {earnedFigure.whole}
                  {digits(earnedFigure)} earned
                </b>
              </span>
            )}
            {!hideBal && !earnedFigure && calculating && (
              <span className="ww-earn-hero__rewards" title={EARNED_TITLE}>
                <b data-testid="earned-calculating">Calculating earnings…</b>
              </span>
            )}
          </div>
        )}
      </div>
      <HomeActions actions={actions} phone={phone} />
      {onSavings ? (
        savingsHydrated && savingsEntries.length === 0 ? (
          <div className="ww-home__cta">
            <DepositArt label="Add funds" note="From Main" />
            <PrimaryGradientButton title="Add funds" onClick={() => setSheet("in")} />
          </div>
        ) : (
          <HomeTransactions
            entries={savingsEntries}
            hydrated={savingsHydrated}
            onViewAll={() => navigate("/activity")}
          />
        )
      ) : (
        <>
          {hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
          {hydrated &&
            requestEntries.map((e) => (
              <div key={e.id} className="ww-home__request">
                {e.node}
              </div>
            ))}
          {hydrated && feedEntries.length === 0 ? (
            <div className="ww-home__cta">
              <DepositArt />
              <PrimaryGradientButton title="Deposit funds" onClick={openDeposit} />
            </div>
          ) : (
            <HomeTransactions
              entries={feedEntries}
              hydrated={hydrated}
              onViewAll={() => navigate("/activity")}
            />
          )}
        </>
      )}
    </section>
  )

  return (
    <>
      <HighGasNotice />
      <LostRegistrationNoticeCard />
      <SecureNameNoticeCard onActivate={openActivationPrompt} />
      <RegisterNameCard />
      <div className="ww-home">
        {onSavings ? (
          <div className="ww-savings__main">
            {card}
            <SavingsCards apy={apy} value={savingsText} onMove={openMove} />
          </div>
        ) : (
          card
        )}

        {!phone && <HomeRail />}
      </div>

      {claim.modal}
      {detailModals}
      {(sheet === "in" || sheet === "out") && (
        <MoveFundsSheet direction={sheet} onClose={() => setSheet(null)} />
      )}
      {sheet !== null && typeof sheet === "object" && (
        <MoveFundsSheet
          direction="in"
          initialAmount={sheet.amount}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "calculator" && (
        <EarningsCalculatorSheet
          apy={apy}
          balances={{
            savings: savings.position?.value,
            main: balanceKnown ? parseUnits(walletBalance, DEFAULT_DECIMALS) : undefined,
          }}
          onMove={(amount) => openMove("in", String(amount))}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  )
}
