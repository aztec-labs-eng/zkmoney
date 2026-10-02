import { useState, type ReactNode } from "react"
import type { Address } from "viem"
import { PUBLIC_TX_LIMIT_USD, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { Network, RegistrationKind } from "@obsidion/core/types"
import { Icon } from "@obsidion/web-ds"
import { formatDateLabel, formatTimeLabel, type CapacityEligibility } from "@obsidion/front-core"
import type { PaylinkSignupQuote } from "../paylink/paylinkSignupQuote"
import { OnboardingCard } from "./OnboardingCard"
import {
  DepositPayBlock,
  PUBLISHING_NOTE,
  RegistrationAddressCard,
  registrationOverLimit,
  useRegistrationFunding,
} from "./steps/DepositAddress"
import { ADDRESS_RECHECK_NOTE, AddressCapacityPanel } from "../deposit/AddressCapacity"
import {
  CheckAgainPill,
  LimitsDrawer,
  SheetHead,
  WaitingBlock,
  type LimitsRowData,
} from "../deposit/addressSheetParts"
import { WalletAboutLimitsSheet } from "../limits/AboutLimitsSheet"
import { sourceFromTarget } from "../limits/capacitySources"
import { InfoButton } from "../limits/InfoButton"
import { formatPublicLimit } from "../limits/publicLimit"
import type { LimitsTopic } from "../limits/aboutLimitsView"
import {
  DEPOSIT_TERMS_PENDING,
  DepositLimitRows,
  depositTermsSplit,
  formatDepositAmount,
  formatDepositDue,
  formatDepositSeen,
  fundingAssetsLabel,
  type DepositTerms,
} from "./steps/DepositTermsRows"
import { PaylinkSignupRows } from "./steps/PaylinkSignupRows"
import { depositTokensFor } from "../deposit/loadDepositFacts"
import { buildErc20TransferUriWithoutAmount } from "../requests/eip681"

export interface RegistrationSheetProps {
  /** Bare tag: on the pill, or in the ask once there is an address. */
  tag: string
  /** Sheet heading before the address exists. */
  title: string
  /** When the name's hold ends, unix ms. */
  reservedUntil?: number
  /** State prose the design has no slot for: expired, wrong chain, queued. */
  note?: ReactNode
  /** What to send. The address half is absent until the claim returns one. */
  payment?: {
    chainLabel: string
    /** The deposit to ask for. Unknown while the schedule it is quoted on is still being settled. */
    total?: bigint
    fpcCut?: bigint
    fee?: bigint
    sweepFee?: bigint
    /** The least deposit the chain accepts; at or above it the sheet stops asking. */
    floor?: bigint
    /** No schedule is being read: the sheet asks the total alone, with no fee or balance rows. */
    scheduleUnavailable?: boolean
    /** The schedule this registration is quoted on. */
    kind: RegistrationKind
    tokenSymbol: string
    /** Picks what the user may send: the settlement token and anything the sweep swaps into it. */
    network: Network
    /** The funding tokens the sweep swaps into the settlement token; unset where none are. */
    swapAssets?: string
    tokenDecimals: number
    /** The reserved address, once the claim has returned one. */
    address?: Address
    /** The address's broadcast has not landed: its status shows under it until the ledger lands it. */
    publishing?: boolean
    /** The broadcast is on its way right now. */
    broadcasting?: boolean
    token?: Address
    chainId?: number
    /** Already at the address, in base units; drives the shortfall line. */
    received?: bigint
    /** The token already at the address: a top-up stays in it, since balances are not summed. */
    receivedToken?: Address
    /** The machine has the deposit: report rather than ask. */
    funded?: boolean
    /** The step's own status check, on the waiting block. */
    check?: {
      /** When it last ran, epoch ms. */
      lastCheckedAt?: number
      /** The last balance read failed. */
      readError?: boolean
      busy: boolean
      onCheck: () => void
      /** Beside the pill: the claim's retry, when one is warranted. */
      action?: ReactNode
    }
    /** Minutes from a deposit being spotted to credited; unknown until the chain's timing is read. */
    arrivalMinutes?: number
  }
  /** Paylink-funded signup: split the note instead of asking for an L1 deposit. The quote is
   *  absent while the cut that prices it is unread. */
  settlement?: {
    quote?: PaylinkSignupQuote
    tokenSymbol: string
    tokenDecimals: number
    speed?: ReactNode
  }
  /** Inline feedback under the payment block. */
  notices?: ReactNode
  /** Caller CTAs: deposit, enter-now, log out. */
  actions?: ReactNode
  /** Withheld while the gate is not dismissible: a queued user has nothing to close back to. */
  onClose?: () => void
  /** The onboarding card's wide frame, or the wallet's standard sheet sizing. */
  variant?: "onboarding" | "wallet"
}

type Payment = NonNullable<RegistrationSheetProps["payment"]>

/** What has reached the address, or nothing. */
function depositSeen(payment: Payment): bigint | undefined {
  return payment.received !== undefined && payment.received > 0n ? payment.received : undefined
}

/**
 * The machine has what it needs, so the sheet stops asking and reports. A deposit at the whole ask
 * covers any floor the ask was priced to, so it reports while the floor is still unread; below the
 * ask an unknown floor is no verdict and the sheet keeps asking.
 */
function depositCovered(payment: Payment): boolean {
  if (payment.funded) return true
  const seen = depositSeen(payment)
  const { floor, total } = payment
  return (
    seen !== undefined &&
    ((floor !== undefined && seen >= floor) || (total !== undefined && seen >= total))
  )
}

/** The address is here or on its way: the sheet is the deposit sheet under registration's rules. */
function asksAtAddress(payment: Payment): boolean {
  return (payment.address !== undefined || payment.publishing === true) && !depositCovered(payment)
}

/**
 * The one registration sheet. Every surface that shows a reservation opens this: the terms step
 * before the address exists, the pending step after it does, and the Home hero. With an address
 * to pay at it is the deposit sheet under registration's rules, and once the deposit is in it is
 * that sheet's spotted layout; before an address the badge head carries the title and the
 * caller's prose. A fixed sheet whose card scrolls, so the close button always sits in the same
 * corner.
 */
export function RegistrationSheet({
  tag,
  title,
  reservedUntil,
  note,
  payment,
  settlement,
  notices,
  actions,
  onClose,
  variant = "onboarding",
}: RegistrationSheetProps) {
  const paid = payment !== undefined && !settlement && depositCovered(payment)
  const atAddress = payment !== undefined && !settlement && asksAtAddress(payment)
  return (
    <OnboardingCard
      className={
        variant === "wallet" ? "ww-reg-sheet ww-reg-sheet--wallet" : "ww-modal--create ww-reg-sheet"
      }
      onClose={onClose}
    >
      <div className="ww-reg-sheet__card">
        {paid ? (
          <DepositReceived {...payment} tag={tag} reservedUntil={reservedUntil} note={note} />
        ) : atAddress ? (
          <RegistrationSheetPayment
            {...payment}
            tag={tag}
            reservedUntil={reservedUntil}
            note={note}
          />
        ) : (
          <>
            <div className="ww-reg-sheet__head">
              <span className="ww-invite-modal-badge ww-invite-modal-badge--brand">
                <Icon name="wallet" size={32} color="#fff" />
              </span>
              <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">{title}</h2>
              <span className="ww-tag-pill">
                <strong>@{tag}</strong>
                <span>.zk.money</span>
              </span>
              {reservedUntil !== undefined && (
                <span className="ww-reserved-until">
                  Reserved until {formatDateLabel(reservedUntil)}, {formatTimeLabel(reservedUntil)}
                </span>
              )}
            </div>

            {note && <p className="ww-reg-sheet__note">{note}</p>}

            {settlement ? (
              <PaylinkSettlementBlock {...settlement} />
            ) : (
              payment && <RegistrationSheetPayment {...payment} tag={tag} />
            )}
          </>
        )}

        {notices}
        {actions}
      </div>
    </OnboardingCard>
  )
}

/**
 * The deposit sheet's spotted layout under registration's rules: the name confirms where the funds
 * would arrive. The check and the claim's retry stay under the card until the name lands.
 */
function DepositReceived({
  tag,
  reservedUntil,
  note,
  ...payment
}: Payment & { tag: string; reservedUntil?: number; note?: ReactNode }) {
  const seen = depositSeen(payment)
  const { check, arrivalMinutes, network, tokenDecimals } = payment
  const got = seen === undefined ? undefined : formatDepositSeen(seen, tokenDecimals)
  return (
    <>
      <SheetHead
        token={depositTokensFor(network)[0]}
        icon={<Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />}
        title={got === undefined ? "Deposit received" : `${got} received`}
        subtitle={
          reservedUntil === undefined
            ? undefined
            : `Reserved until ${formatDateLabel(reservedUntil)}, ${formatTimeLabel(reservedUntil)}`
        }
        smallSubtitle
      />
      {note && <p className="ww-reg-sheet__note">{note}</p>}
      <WaitingBlock
        state="spotted"
        label="Confirming your name"
        sent={got}
        arrivalMinutes={arrivalMinutes}
      />
      <p className="ww-deposit-sheet__note">
        You can close this screen. We'll tell you when @{tag} is yours.
      </p>
      {check && (
        <span className="ww-deposit-sheet__live-actions">
          <CheckAgainPill
            checking={check.busy}
            onClick={check.onCheck}
            testId="deposit-check-again"
          />
          {check.action}
        </span>
      )}
    </>
  )
}

/** What fits right now on the address's own bucket, as the limits row says it. */
function limitNowLabel(eligibility: CapacityEligibility): string {
  if (eligibility.kind === "checking") return DEPOSIT_TERMS_PENDING
  if (!("snapshot" in eligibility)) return "Could not check"
  const { availableAtomic, decimals } = eligibility.snapshot
  const publicLimit = BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(decimals)
  const figure =
    availableAtomic >= publicLimit
      ? formatPublicLimit()
      : formatDepositAmount(availableAtomic, decimals)
  return `${figure} incl. fees${eligibility.kind === "stale" ? " (not current)" : ""}`
}

/**
 * The deposit sheet with registration's rules: the ask in the head, the address on its card, the
 * live check under it, and the schedule's figures in the drawer. Before the claim returns an
 * address only the drawer renders, under the sheet's own head.
 */
function RegistrationSheetPayment({
  tag,
  reservedUntil,
  note,
  address,
  publishing,
  broadcasting,
  token,
  chainId,
  chainLabel,
  network,
  received,
  receivedToken,
  check,
  arrivalMinutes,
  ...terms
}: Payment & { tag: string; reservedUntil?: number; note?: ReactNode }) {
  const { total, fpcCut, tokenSymbol, tokenDecimals, kind } = terms
  const atAddress = address !== undefined || publishing === true
  // The settlement token leads the picker; the code encodes a transfer of it.
  const coin = depositTokensFor(network)[0]
  const due = (v: bigint) => formatDepositDue(v, tokenDecimals)
  const got = (v: bigint) => formatDepositSeen(v, tokenDecimals)
  const seen = received !== undefined && received > 0n ? received : undefined
  const remaining =
    seen !== undefined && total !== undefined && total > seen ? total - seen : undefined
  const overLimit = registrationOverLimit({
    token,
    chainId,
    decimals: tokenDecimals,
    askAtomic: total,
    scheduleFeeAtomic: terms.fee,
    fpcCutAtomic: fpcCut,
  })
  const registration = useRegistrationFunding({
    address,
    askAtomic: total,
    decimals: tokenDecimals,
    tokenSymbol,
  })

  const qrUri =
    address && token && chainId !== undefined
      ? buildErc20TransferUriWithoutAmount({ token: coin.address ?? token, chainId, to: address })
      : undefined
  const title =
    total === undefined ? `Claim @${tag}` : `Send at least ${due(total)} to claim @${tag}`
  const fundingLine = `Send ${fundingAssetsLabel(network)} on ${chainLabel}${
    address ? " to the address below" : ""
  }. Other tokens or networks can't be recovered.`
  const subtitle = publishing
    ? broadcasting
      ? "Publishing your deposit address…"
      : PUBLISHING_NOTE
    : total === undefined
    ? "Confirming your deposit amount."
    : fundingLine

  if (!atAddress) {
    return (
      <RegistrationLimits
        terms={terms}
        registration={registration}
        arrivalMinutes={arrivalMinutes}
        note={fundingLine}
      />
    )
  }

  return (
    <>
      <SheetHead token={coin} busy={!!publishing} title={title} subtitle={subtitle} />
      {note && <p className="ww-reg-sheet__note">{note}</p>}
      <RegistrationAddressCard
        address={address}
        qrUri={qrUri}
        icon={coin.icon}
        networkName={chainLabel}
        kind={kind}
        publishing={publishing}
        overLimit={overLimit}
        capacityHold={registration.hold}
        capacityWarning={registration.capacityWarning}
        action={
          // The pay pill encodes a figure to send: it waits for one rather than naming a guess.
          address &&
          token &&
          chainId !== undefined &&
          total !== undefined && (
            <DepositPayBlock
              compact
              address={address}
              token={token}
              chainId={chainId}
              total={remaining ?? total}
              heldToken={remaining !== undefined ? receivedToken : undefined}
              terms={remaining === undefined ? terms : undefined}
              overLimit={overLimit}
              funding={registration.funding}
            />
          )
        }
      >
        {(address || check) && (
          <WaitingBlock
            state="waiting"
            line={
              remaining !== undefined
                ? `${got(seen!)} of ${due(total!)} received · Send at least ${due(remaining)} more`
                : `Balance at this address: ${got(seen ?? 0n)}`
            }
            lastReadAt={check?.lastCheckedAt}
            readError={check?.readError}
            checking={check?.busy}
            onCheck={check?.onCheck}
            action={check?.action}
          />
        )}
      </RegistrationAddressCard>
      <RegistrationLimits
        terms={terms}
        address={address}
        registration={registration}
        reservedUntil={reservedUntil}
        arrivalMinutes={arrivalMinutes}
      />
    </>
  )
}

/**
 * What the ask covers and what fits: the capacity panel under an address, the limits and fees
 * drawer, and the About limits sheet either opens.
 */
export function RegistrationLimits({
  terms,
  address,
  registration,
  reservedUntil,
  arrivalMinutes,
  note,
}: {
  /** The schedule's figures. An unknown kind prices as paid. */
  terms: Omit<DepositTerms, "kind"> & { kind?: RegistrationKind }
  /** The reserved address; without one the drawer stands alone. */
  address?: Address
  registration: ReturnType<typeof useRegistrationFunding>
  /** In the drawer, for a sheet whose head no longer carries the reservation. */
  reservedUntil?: number
  arrivalMinutes?: number
  /** Fine print at the top of the drawer. */
  note?: ReactNode
}) {
  const { total, tokenSymbol, tokenDecimals, kind, scheduleUnavailable, swapAssets } = terms
  const free = kind === "earned_tag"
  const priced = !scheduleUnavailable
  const fmt = (v: bigint) => formatDepositAmount(v, tokenDecimals)
  const due = (v: bigint) => formatDepositDue(v, tokenDecimals)
  const { price, funding, opening } = depositTermsSplit(terms)
  const [aboutLimits, setAboutLimits] = useState<LimitsTopic>()

  const rows: LimitsRowData[] = []
  if (free || priced) {
    rows.push({
      label: "Tag price",
      value: free ? (
        <span style={{ color: "var(--accent-green)" }}>Waived</span>
      ) : price === undefined ? (
        DEPOSIT_TERMS_PENDING
      ) : (
        fmt(price)
      ),
      testId: "deposit-terms-tag-price",
    })
  }
  if (priced) {
    rows.push(
      {
        label: "Network fee",
        value: funding === undefined ? DEPOSIT_TERMS_PENDING : fmt(funding),
        testId: "deposit-terms-network-fee",
      },
      {
        label: "Opening balance",
        value: opening === undefined ? DEPOSIT_TERMS_PENDING : fmt(opening),
        testId: "deposit-terms-opening-balance",
      },
    )
  }
  if (address) {
    rows.push({
      label: "Limit right now",
      value: limitNowLabel(registration.eligibility),
      testId: "deposit-limit-now",
      info: (
        <InfoButton
          label="About network capacity"
          testId="about-capacity-link"
          onClick={() => setAboutLimits("capacity")}
        />
      ),
      action: (
        <CheckAgainPill
          checking={registration.eligibility.kind === "checking"}
          onClick={registration.capacity.retry}
          testId="funding-capacity-retry"
        />
      ),
    })
  }
  if (reservedUntil !== undefined) {
    rows.push({
      label: "Reserved until",
      value: `${formatDateLabel(reservedUntil)}, ${formatTimeLabel(reservedUntil)}`,
      testId: "deposit-terms-reserved-until",
    })
  }
  rows.push({
    label: "Deposit arrival time",
    value: arrivalMinutes === undefined ? "A few minutes" : `~${arrivalMinutes} minutes`,
    testId: "deposit-terms-arrival",
  })

  return (
    <>
      {address && (
        <AddressCapacityPanel
          view={registration.view}
          onRetry={registration.capacity.retry}
          onAboutLimits={() => setAboutLimits("capacity")}
        />
      )}
      <LimitsDrawer
        summary={
          total === undefined ? (
            <span data-testid="deposit-terms-total">{DEPOSIT_TERMS_PENDING}</span>
          ) : (
            <>
              Send at least <span data-testid="deposit-terms-total">{due(total)}</span>
            </>
          )
        }
        rows={rows}
      >
        {note && <p className="ww-deposit-sheet__fine">{note}</p>}
        {free && (
          <p className="ww-deposit-sheet__fine" data-testid="deposit-terms-waiver">
            The tag is free
            {priced && funding !== undefined && funding > 0n
              ? `, and ${fmt(funding)} is network funding`
              : ""}
            .
          </p>
        )}
        {priced && swapAssets && (
          <p className="ww-deposit-sheet__fine" data-testid="deposit-terms-swap-note">
            The opening balance assumes you send {tokenSymbol}. {swapAssets} is swapped to{" "}
            {tokenSymbol} at the market rate, so the balance can differ.
          </p>
        )}
        {tokenSymbol !== WALLET_TOKEN_SYMBOL && (
          <p className="ww-deposit-sheet__fine" data-testid="deposit-terms-arrival-note">
            Your opening balance is set when your {tokenSymbol} arrives.
          </p>
        )}
        <DepositLimitRows
          info={
            <InfoButton label="About the deposit limit" onClick={() => setAboutLimits("limit")} />
          }
        />
      </LimitsDrawer>
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic={aboutLimits}
          details={{
            capacity: address && <p className="ww-about-limits__note">{ADDRESS_RECHECK_NOTE}</p>,
          }}
          // Before the claim: no account yet, and the address will come from the active deployment.
          capacity={address ? sourceFromTarget(registration.capacity) : { kind: "active" }}
          account={!!address}
          onClose={() => setAboutLimits(undefined)}
        />
      )}
    </>
  )
}

function PaylinkSettlementBlock({
  quote,
  tokenSymbol,
  tokenDecimals,
  speed,
}: NonNullable<RegistrationSheetProps["settlement"]>) {
  return (
    <>
      <p className="ww-reg-sheet__summary">
        <Icon name="coins" size={20} color="#fff" />
        <span>
          The fees come out of the payment to register your tag; the remainder stays in your wallet.
          Registration can take up to 40 minutes.
        </span>
      </p>
      <div className="ww-reg-sheet__details">
        <div className="ww-reg-sheet__amounts">
          <PaylinkSignupRows
            quote={quote}
            tokenSymbol={tokenSymbol}
            tokenDecimals={tokenDecimals}
            speed={speed}
          />
        </div>
      </div>
    </>
  )
}
