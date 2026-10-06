import { useEffect, useState } from "react"
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  HomeQuickActionsRow,
  Icon,
  LiquidGlassPill,
  PrimaryGradientButton,
  ProgressSpinner,
  Spinner,
} from "@obsidion/web-ds"
import { useBalance, useSavings, type SavingsDirection } from "@obsidion/front-core"
import { useNavigate } from "react-router-dom"
import { DepositArt } from "../DepositArt"
import { HighGasNotice } from "../HighGasNotice"
import { PhoneIcon, type PhoneIconName } from "../PhoneIcon"
import { usePhoneLayout } from "../usePhoneLayout"
import earnCoin from "../../assets/home/earn-coin.webp"
import quickFresh from "../../assets/home/quick-fresh.webp"
import quickPaylink from "../../assets/home/quick-paylink.webp"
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
import { apyPercent } from "../../features/savings/EarningsCalculator"
import { MoveFundsSheet } from "../../features/savings/MoveFundsSheet"
import { useFreshAddressAvailable } from "../../features/withdraw/freshAddressAvailability"
import { usdAtomic, usdBalance } from "../format"
import { useHideBalances } from "../prefs"
import { BalanceSkeleton } from "../Skeletons"
import { customEndpointsLabel } from "../EndpointsModal"
import { HomeTransactions } from "./HomeTransactions"
import { useActivityEntries } from "./useActivityEntries"

const HIDDEN = "$••••••"

interface HomeAction {
  title: string
  icon: string
  /** The phone glyph where one exists; the desktop icon stands in otherwise. */
  phoneIcon?: PhoneIconName
  run: () => void
  disabled?: boolean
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
 * Home. Reached through the identity and unlock gates. The card shows Main, or Savings where the
 * profile lists its asset; the promos under it lead to Savings, paylinks and fresh addresses.
 */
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
  const [account, setAccount] = useState<SavingsAccount>("main")
  const [moveSheet, setMoveSheet] = useState<SavingsDirection | null>(null)
  const onSavings = savings.available && account === "savings"
  const apy = savings.position?.apy
  const apyLabel = apy === undefined ? undefined : `${apyPercent(apy)} APY`
  const mainText = hideBal ? HIDDEN : usdBalance(walletBalance)
  const savingsText = hideBal ? HIDDEN : savings.position ? usdAtomic(savings.position.value) : "—"
  const totalText = hideBal
    ? HIDDEN
    : savings.position && balanceKnown
    ? usdAtomic(parseUnits(walletBalance, DEFAULT_DECIMALS) + savings.position.value)
    : "—"
  const balanceText = onSavings ? savingsText : mainText
  const balanceShown = onSavings ? savings.hydrated : balanceKnown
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
  const { entries, savingsEntries, hydrated, detailModals } = useActivityEntries()
  const customEndpoints = customEndpointsLabel(getConfig().endpoints)
  const requestEntries = entries.filter((entry) => entry.incomingRequest)
  const feedEntries = entries.filter((entry) => !entry.incomingRequest)
  const fresh = useFreshAddressAvailable() === true

  const actions: HomeAction[] = onSavings
    ? [
        {
          title: "Add funds",
          icon: "receive",
          phoneIcon: "arrow-down",
          run: () => setMoveSheet("in"),
        },
        { title: "Move to Main", icon: "payments-arrows", run: () => setMoveSheet("out") },
        {
          title: "Withdraw",
          icon: "tray-withdraw",
          phoneIcon: "tray-withdraw",
          run: () => {},
          disabled: true,
        },
      ]
    : savings.available
    ? [
        {
          title: "Receive",
          icon: "receive",
          phoneIcon: "arrow-down",
          run: () => navigate("/receive"),
        },
        { title: "Send", icon: "send", phoneIcon: "send", run: () => navigate("/send") },
        { title: "Move", icon: "payments-arrows", run: () => setMoveSheet("in") },
        {
          title: "Withdraw",
          icon: "tray-withdraw",
          phoneIcon: "tray-withdraw",
          run: () => navigate("/withdraw"),
        },
      ]
    : [
        { title: "Deposit", icon: "coins", phoneIcon: "coins", run: openDeposit },
        ...(phone
          ? [
              {
                title: "Receive",
                icon: "arrow-down",
                phoneIcon: "arrow-down" as const,
                run: () => navigate("/receive"),
              },
              {
                title: "Send",
                icon: "send",
                phoneIcon: "send" as const,
                run: () => navigate("/send"),
              },
            ]
          : [
              {
                title: "Send",
                icon: "send",
                phoneIcon: "send" as const,
                run: () => navigate("/send"),
              },
              {
                title: "Receive",
                icon: "arrow-down",
                phoneIcon: "arrow-down" as const,
                run: () => navigate("/receive"),
              },
            ]),
        {
          title: "Withdraw",
          icon: "tray-withdraw",
          phoneIcon: "tray-withdraw",
          run: () => navigate("/withdraw"),
        },
      ]

  const promos = [
    ...(savings.available
      ? [
          {
            id: "savings",
            label: "Open Savings",
            title:
              onSavings && apy !== undefined
                ? `Add $500 more, earn $${(500 * apy).toFixed(2)} a year`
                : apyLabel
                ? `Earn ${apyLabel} on your savings`
                : "Earn on your savings",
            body:
              onSavings && apyLabel
                ? `Rewards are paid daily at ${apyLabel}. Move funds back to Main any time.`
                : "Move funds from your balance and watch the cents tick up in real time.",
            art: earnCoin,
            run: () => navigate("/savings"),
          },
        ]
      : []),
    {
      id: "paylink",
      label: "Create payment link",
      title: "Send money to anyone via paylink",
      body: "Generate a shareable paylink. You can pay anyone, no account needed.",
      art: quickPaylink,
      run: () => navigate("/links/new"),
    },
    ...(fresh
      ? [
          {
            id: "fresh",
            label: "Withdraw to a fresh address",
            title: "Exit money to a fresh address",
            body: "Withdraw to a new address and add gas simultaneously. Full onchain privacy.",
            art: quickFresh,
            run: () => navigate("/withdraw/fresh"),
          },
        ]
      : []),
  ]

  return (
    <>
      <HighGasNotice />
      <LostRegistrationNoticeCard />
      <SecureNameNoticeCard onActivate={openActivationPrompt} />
      <RegisterNameCard />
      <div className="ww-home">
        <section className="ww-home__wallet">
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
                {!onSavings && balanceKnown && balanceSyncing && (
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
                }${
                  !onSavings && balanceKnown && balanceSyncing
                    ? " ww-home__balance-value--syncing"
                    : ""
                }`}
                data-testid={onSavings ? "savings-balance" : "wallet-balance"}
                aria-busy={!onSavings && balanceKnown && balanceSyncing}
              >
                {balanceText}
              </span>
            )}
            {onSavings && apyLabel && <span className="ww-pill ww-pill--green">{apyLabel}</span>}
          </div>
          {phone ? (
            <div className="zkm-quick-actions ww-home__phone-actions">
              {actions.map((action) => (
                <button
                  key={action.title}
                  type="button"
                  className="zkm-btn-reset zkm-quick-action zkm-pressable"
                  disabled={action.disabled}
                  onClick={action.run}
                >
                  <span className="zkm-quick-action__tile">
                    {action.phoneIcon ? (
                      <PhoneIcon name={action.phoneIcon} size={32} />
                    ) : (
                      <Icon name={action.icon} size={32} />
                    )}
                  </span>
                  <span className="zkm-quick-action__caption">{action.title}</span>
                </button>
              ))}
            </div>
          ) : (
            <HomeQuickActionsRow
              actions={actions.map(({ title, icon, run, disabled }) => ({
                title,
                icon,
                onClick: run,
                disabled,
              }))}
            />
          )}
          {onSavings ? (
            <HomeTransactions
              entries={savingsEntries}
              hydrated={hydrated}
              onViewAll={() => navigate("/savings")}
            />
          ) : (
            <>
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

        {!phone && (
          <div className="ww-quick__slides ww-home__promos">
            {promos.map((promo) => (
              <button
                key={promo.id}
                type="button"
                className={`zkm-btn-reset ww-banner ww-quick__slide ww-quick__slide--${promo.id}`}
                aria-label={promo.label}
                onClick={promo.run}
              >
                <span className="ww-banner__text">
                  <span className="ww-banner__title">{promo.title}</span>
                  <span className="ww-banner__body">{promo.body}</span>
                </span>
                <img src={promo.art} alt="" />
              </button>
            ))}
          </div>
        )}
      </div>

      {claim.modal}
      {detailModals}
      {moveSheet && <MoveFundsSheet direction={moveSheet} onClose={() => setMoveSheet(null)} />}
    </>
  )
}
