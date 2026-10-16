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
  type SavingsPosition,
  savingsEarned,
  savingsEarningsPending,
  useBalance,
  useSavings,
} from "@obsidion/front-core"
import { useNavigate, useSearchParams } from "react-router-dom"
import { DepositArt } from "../DepositArt"
import { HighGasNotice, HighL2FeeNotice } from "../HighGasNotice"
import { PhoneIcon } from "../PhoneIcon"
import { usePhoneLayout } from "../usePhoneLayout"
import { LostRegistrationNoticeCard } from "../../features/onboarding/LostRegistrationNoticeCard"
import { RegisterNameCard } from "../../features/onboarding/SecureNameNoticeCard"
import { ActivationHome } from "../../features/onboarding/ActivationHome"
import { useTagPresentationPending } from "../../features/onboarding/webRegistration"
import { getConfig } from "../../config/env"
import { healRegistrationDeposits } from "../../features/onboarding/registrationDepositSeed"
import { discoverRegistrationDeposits } from "../../features/onboarding/registrationRederive"
import { peekClaimStash } from "../../features/paylink/claimStash"
import { takeClaimPromptRequest, useClaimPromptRequest } from "../../features/paylink/claimPrompt"
import { useClaimLinkFlow } from "../../features/paylink/useClaimLinkFlow"
import { AccountSwitcher, type SavingsAccount } from "../../features/savings/AccountSwitcher"
import { EarningsCalculatorSheet, apyPercent } from "../../features/savings/EarningsCalculator"
import { MoveFundsSheet } from "../../features/savings/MoveFundsSheet"
import {
  ESTIMATE_TITLE,
  splitTicking,
  useSavingsEstimate,
} from "../../features/savings/savingsEstimate"
import { PAYMENTS_PATH } from "../../features/payments/paths"
import { RequestsUnavailableNotice } from "../../features/requests/RequestsUnavailableNotice"
import { usdAtomicFloor } from "../format"
import { useHideBalances } from "../prefs"
import { BalanceSkeleton } from "../Skeletons"
import { customEndpointsLabel } from "../EndpointsModal"
import { UpgradeBanner } from "../../features/migration/UpgradeIntro"
import { HomeActions, type HomeAction } from "./HomeActions"
import { HomeActivitySection } from "./HomeActivitySection"
import { HomePage } from "./HomePage"
import { useActivityEntries } from "./useActivityEntries"

const HIDDEN = "$••••••"
const EARNED_TITLE =
  "What your Savings balance is worth above what it cost you, at today's share price."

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
 * A Savings figure carried to now at its rate, its small digits ticking (more of them on a small
 * balance); the tick re-renders only this. `at` maps the carried value to the figure shown.
 */
function TickingUsd({
  position,
  at,
}: {
  position: SavingsPosition | null
  at: (value: bigint) => bigint
}) {
  const estimate = useSavingsEstimate(position, true)
  if (estimate.value === undefined) return null
  const value = at(estimate.value)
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
  // Track registration deposits once their claim inputs are available.
  useEffect(() => {
    const timer = setTimeout(
      () => void healRegistrationDeposits(getConfig()).catch(() => {}),
      4_000,
    )
    void discoverRegistrationDeposits(getConfig()).catch(() => {})
    return () => clearTimeout(timer)
  }, [])

  const pending = useTagPresentationPending()
  // A payment link can fund signup before the account view opens.
  const [claimFragment, setClaimFragment] = useState(peekClaimStash)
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
    () => setClaimAsked(false),
  )
  return (
    <>
      {pending ? (
        <HomePage>
          <LostRegistrationNoticeCard />
          <ActivationHome />
        </HomePage>
      ) : (
        <AccountHome />
      )}
      {claim.modal}
    </>
  )
}

function AccountHome() {
  const navigate = useNavigate()
  const phone = usePhoneLayout()

  const { walletBalance, balanceKnown, balanceSyncing, balanceSyncProgress } = useBalance()
  const [hideBal, setHideBal] = useHideBalances()
  const savings = useSavings()
  const [params] = useSearchParams()
  const account: SavingsAccount =
    savings.available && params.get("account") === "savings" ? "savings" : "main"
  const setAccount = (next: SavingsAccount) =>
    navigate(next === "savings" ? "/?account=savings" : "/")
  const [sheet, setSheet] = useState<SavingsDirection | { amount?: string } | "calculator" | null>(
    null,
  )
  const openMove = (direction: SavingsDirection, amount?: string) =>
    setSheet(direction === "in" && amount !== undefined ? { amount } : direction)
  const onSavings = account === "savings"
  const apy = savings.position?.apy
  const apyLabel = apy === undefined ? undefined : `${apyPercent(apy)} APY`
  const {
    entries,
    savingsEntries,
    savingsHydrated,
    savingsLedger,
    arriving,
    hydrated,
    requestsUnavailable,
    detailModals,
  } = useActivityEntries()
  // Funds on their way count where they land, flat: they neither tick nor earn until they arrive.
  const mainShown = parseUnits(walletBalance, DEFAULT_DECIMALS) + arriving.main
  const mainText = hideBal ? HIDDEN : usdAtomicFloor(mainShown)
  // The last read value; the ticking figures carry it to now in their own components.
  const estimate = useSavingsEstimate(savings.position, false)
  const savingsShown = estimate.value === undefined ? undefined : estimate.value + arriving.savings
  const savingsValueText = savingsShown === undefined ? undefined : usdAtomicFloor(savingsShown)
  const totalValue =
    savingsShown !== undefined && balanceKnown ? mainShown + savingsShown : undefined
  const savingsText = hideBal ? HIDDEN : savingsValueText ?? "—"
  const totalText = hideBal ? HIDDEN : totalValue === undefined ? "—" : usdAtomicFloor(totalValue)
  // What the shares held now have earned: their value (ticking when it ticks) less what they cost.
  // Shown once the position's value is read, while there is a position or a counted move.
  const earnable =
    savingsLedger !== undefined &&
    estimate.value !== undefined &&
    ((savings.position?.shares ?? 0n) > 0n || savingsLedger.counted > 0)
  const sharesHeld = savings.position?.shares ?? 0n
  const earned =
    earnable && savingsLedger && estimate.value !== undefined
      ? savingsEarned(savingsLedger, estimate.value, sharesHeld)
      : undefined
  // Figures still being read from the escrow runs: the slot says so instead of going blank.
  const calculating =
    earnable && !!savingsLedger && earned === undefined && savingsEarningsPending(savingsLedger)
  // Nothing in the slot: the console says why, with every input, once per change.
  const hiddenKey =
    onSavings && !hideBal && earned === undefined && !calculating
      ? [
          savings.hydrated,
          savings.position?.shares,
          savings.position?.value,
          estimate.value,
          savingsLedger?.counted,
          savingsLedger?.shares,
          savingsLedger?.basis,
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
          ? `counted ${savingsLedger.counted}, shares ${savingsLedger.shares}, basis ${
              savingsLedger.basis
            }, excluded [${savingsLedger.excluded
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
  const balanceText = onSavings ? savingsText : mainText
  const balanceShown = onSavings ? savings.hydrated : balanceKnown
  const syncing = !onSavings && balanceKnown && balanceSyncing
  const openDeposit = () => navigate("/deposit")
  const customEndpoints = customEndpointsLabel(getConfig().endpoints)
  const requestEntries = entries.filter((entry) => entry.incomingRequest)
  const feedEntries = entries.filter((entry) => !entry.incomingRequest)

  const receive: HomeAction = {
    title: "Receive",
    icon: "arrow-down",
    phoneIcon: "arrow-down",
    run: () => navigate(PAYMENTS_PATH),
  }
  const send: HomeAction = {
    title: "Send",
    icon: "send",
    phoneIcon: "send",
    run: () => navigate(PAYMENTS_PATH),
  }
  const withdraw: HomeAction = {
    title: "Withdraw",
    icon: "tray-withdraw",
    phoneIcon: "tray-withdraw",
    run: () => navigate("/withdraw"),
  }
  const savingsEmpty = savingsHydrated && savingsEntries.length === 0
  const actions: HomeAction[] = onSavings
    ? [
        {
          title: "Add to Savings",
          icon: "earn",
          phoneIcon: "earn",
          highlighted: savingsEmpty,
          run: () => setSheet("in"),
        },
        {
          title: "Move to Main Account",
          icon: "payments-arrows-horizontal",
          run: () => setSheet("out"),
        },
        { title: "Calculate", icon: "calculator", run: () => setSheet("calculator") },
      ]
    : [
        { title: "Deposit", icon: "coins", phoneIcon: "coins", run: openDeposit },
        send,
        receive,
        withdraw,
      ]

  const card = (
    <div className="ww-home__account">
      <section
        className="ww-home__wallet"
        aria-label={onSavings ? "Savings" : "Main Account"}
      >
        <div className="ww-home__balance">
          <div className="ww-home__balance-label">
            {savings.available ? (
              <AccountSwitcher
                selected={account}
                onSelect={setAccount}
                mainBalance={balanceKnown ? mainText : "—"}
                savingsBalance={savingsText}
                total={totalText}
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
          <div className="ww-home__balance-row">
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
                {onSavings && !hideBal && savingsValueText !== undefined ? (
                  <TickingUsd
                    position={savings.position}
                    at={(value) => value + arriving.savings}
                  />
                ) : (
                  balanceText
                )}
              </span>
            )}
            {onSavings && apyLabel && (
              <span
                className="ww-pill ww-pill--green"
                title="Current APY. The rate is variable and set by Sky."
              >
                {apyLabel}
              </span>
            )}
          </div>
          {onSavings && !hideBal && (earned !== undefined || calculating) && (
            <div className="ww-home__balance-meta">
              {earned !== undefined && (
                <span className="ww-home__earned" title={EARNED_TITLE}>
                  <b data-positive={earned > 0n || undefined}>
                    {earned > 0n ? "+" : ""}
                    {earned < 0n || !savingsLedger ? (
                      usdAtomicFloor(earned)
                    ) : (
                      <TickingUsd
                        position={savings.position}
                        at={(value) => savingsEarned(savingsLedger, value, sharesHeld) ?? earned}
                      />
                    )}{" "}
                    earned
                  </b>
                </span>
              )}
              {earned === undefined && calculating && (
                <span className="ww-home__earned" title={EARNED_TITLE}>
                  <b data-testid="earned-calculating">Calculating earnings…</b>
                </span>
              )}
            </div>
          )}
        </div>
        {!onSavings && <UpgradeBanner />}
        <HomeActions actions={actions} phone={phone} />
        {onSavings ? (
          savingsEmpty ? (
            <section className="ww-savings-empty" aria-label="Savings activity">
              <Icon name="history-clock" size={32} />
              <h2 className="zkm-type-card-title">No Savings activity yet</h2>
              <p>Transfers between Main Account and Savings will appear here.</p>
            </section>
          ) : (
            <HomeActivitySection
              title="Recent activity"
              entries={savingsEntries.slice(0, 3)}
              loading={!savingsHydrated}
              onViewAll={() => navigate("/activity?account=savings")}
            />
          )
        ) : (
          <>
            {hydrated && requestsUnavailable && <RequestsUnavailableNotice />}
            {hydrated && requestEntries.length > 0 && (
              <HomeActivitySection
                title="Incoming requests"
                count={requestEntries.length}
                entries={requestEntries.slice(0, 2)}
              />
            )}
            {hydrated && feedEntries.length === 0 ? (
              <div className="ww-home__cta">
                <DepositArt />
                <PrimaryGradientButton title="Deposit funds" onClick={openDeposit} />
              </div>
            ) : (
              <HomeActivitySection
                title="Recent activity"
                entries={feedEntries.slice(0, 3)}
                loading={!hydrated}
                onViewAll={() => navigate("/activity")}
              />
            )}
          </>
        )}
      </section>
    </div>
  )

  return (
    <>
      <HomePage title={onSavings ? "Savings Account" : "Home"} resetKey={account}>
        <HighL2FeeNotice />
        <HighGasNotice />
        <LostRegistrationNoticeCard />
        <RegisterNameCard />
        {card}
      </HomePage>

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
