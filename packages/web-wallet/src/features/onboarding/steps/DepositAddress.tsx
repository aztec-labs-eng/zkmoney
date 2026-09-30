import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import {
  erc20Abi,
  formatUnits,
  TransactionNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Hex,
} from "viem"
import type { RegistrationKind } from "@obsidion/core/types"
import {
  addressShareDecision,
  depositTokenValuation,
  fixedAmountLimits,
  isCapacityAffirmative,
  type PortalCapacityStore,
  type RequiredCredit,
} from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { getConfig } from "../../../config/env"
import { l1PublicClient } from "../../../config/oxideTuple"
import { showErrorModal, showReportableError } from "../../../errors/errorModal"
import { shortAddr } from "../../../ui/format"
import { useCopy } from "../../../ui/hooks"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import {
  getL1Clients,
  isWalletDisconnect,
  isWalletRejection,
  useL1Wallet,
} from "../../deposit/l1Wallet"
import {
  capacityHold,
  registrationRequiredCredit,
  targetEligibility,
  useTargetCapacity,
  type CapacityHold,
  type TargetCapacity,
} from "../../deposit/targetCapacity"
import { capacityShareWarning } from "../../deposit/AddressCapacity"
import { fundingCapacityView, type FundingCapacityView } from "../../deposit/fundingCapacity"
import { FundingPreflightError, runFundingPreflight } from "../../deposit/fundingPreflight"
import { readL1DepositTokenBalance } from "../../deposit/l1DepositTokenBalance"
import { OneTimeAddressWarning } from "../../deposit/OneTimeAddressWarning"
import { formatPublicLimit } from "../../limits/publicLimit"
import { reportRegistrationDepositShown } from "../registrationFunnel"
import connectIcon from "../../../assets/deposit/eth-fill.svg"

/** `0x4a88F2...3d6A9f`. The full address rides the copy button's label and title. */
function shorten(address: Address): string {
  return `${address.slice(0, 8)}...${address.slice(-6)}`
}

type OverLimit = "public" | "protocol"

const OVER_LIMIT_COPY: Record<OverLimit | CapacityHold, string> = {
  public: `This deposit is over the ${formatPublicLimit()} limit.`,
  protocol: "This deposit is over the network's maximum per deposit.",
  // The capacity line says why; this says what it holds.
  capacity: "Copy is paused until this deposit fits current capacity.",
  ceiling: "This deposit can't fit the network's deposit capacity, even when it is full.",
}

const CAPACITY_UNCONFIRMED = "Paying from your wallet waits until network capacity is confirmed."
const PAYMENT_FAILED = "The funding transaction failed or was replaced. Try again."
const PAYMENT_UNKNOWN =
  "We could not find this payment on the network. Check your wallet app. If it shows the payment, do not pay again."

function isUnknownTransaction(hash: Hex): Promise<boolean> {
  return l1PublicClient(getConfig())
    .getTransaction({ hash })
    .then(
      () => false,
      (e) => e instanceof TransactionNotFoundError,
    )
}

/** What a connected payment to a registration address needs from shared capacity. */
export interface RegistrationFunding {
  /** The bucket of the portal the address forwards to; unset while it is not known. */
  store?: PortalCapacityStore
  required: RequiredCredit
  /** A fresh reading fits the ask, so a new payment may start. */
  canFund: boolean
  /** Why a new payment is held, when it is. */
  reason?: string
}

/**
 * Shared capacity for a registration address, from the bucket of the portal its recorded origin
 * names. The ask counts whole, whatever part of it has arrived: the sweep forwards the balance.
 */
export function useRegistrationFunding(input: {
  address?: Address
  askAtomic?: bigint
  decimals: number
  /** The settlement token the ask is quoted in. */
  tokenSymbol: string
}): {
  capacity: TargetCapacity
  view: FundingCapacityView
  /** Known capacity cannot take the ask. */
  hold?: CapacityHold
  capacityWarning?: string
  funding: RegistrationFunding
} {
  const capacity = useTargetCapacity(
    input.address ? { kind: "recorded", sipaAddress: input.address } : { kind: "unproven" },
  )
  const required = registrationRequiredCredit(capacity, input.askAtomic, input.decimals)
  const eligibility = targetEligibility(capacity, required)
  const view = fundingCapacityView({
    eligibility,
    mode: "fixed",
    symbol: input.tokenSymbol,
    sentSymbol: input.tokenSymbol,
    exactCredit: true,
  })
  const share = addressShareDecision(eligibility, true)
  const canFund = isCapacityAffirmative(eligibility)
  return {
    capacity,
    view,
    hold: capacityHold(eligibility),
    capacityWarning: capacityShareWarning(share),
    funding: {
      store: capacity.store,
      required,
      canFund,
      reason: canFund ? undefined : view.statusText ?? CAPACITY_UNCONFIRMED,
    },
  }
}

/**
 * Which per-deposit limit a registration ask is over, if any. The token is the portal token the
 * ask is quoted in. Figures not read yet leave their check open rather than failing it.
 */
export function registrationOverLimit(input: {
  token?: Address
  chainId?: number
  decimals: number
  askAtomic?: bigint
  scheduleFeeAtomic?: bigint
  fpcCutAtomic?: bigint
}): OverLimit | undefined {
  const { token, chainId, decimals, askAtomic, scheduleFeeAtomic, fpcCutAtomic } = input
  const valuation =
    token && chainId !== undefined
      ? depositTokenValuation({ chainId, portalToken: token, token })
      : undefined
  return fixedAmountLimits(
    { kind: "registration", decimals, askAtomic, scheduleFeeAtomic, fpcCutAtomic },
    valuation,
  )?.over
}

/**
 * Where to send: one ringed row, the address short enough to check against a wallet's own display
 * and one tap to copy in full. The live check sits at its right.
 */
export function DepositAddressRow({
  address,
  kind,
  note,
  overLimit,
  capacityHold: hold,
  capacityWarning,
}: {
  address: Address
  /** The schedule the deposit this row asks for was quoted on; rides the funnel event. */
  kind?: RegistrationKind
  /** Small line under the row, right-aligned: when it was last checked, and the retry. */
  note?: ReactNode
  /** The ask is over a per-deposit limit: the address stays visible but is not offered to copy. */
  overLimit?: OverLimit
  /** Known capacity cannot take the ask: copy is held like `overLimit`. */
  capacityHold?: CapacityHold
  /** Said on every copy while capacity is zero or unconfirmed. */
  capacityWarning?: string
}) {
  const { copied, copy } = useCopy()
  const [warning, setWarning] = useState(false)
  const held = overLimit ?? hold
  // An address that becomes known not to fit is no longer offered: an open warning closes.
  useEffect(() => {
    if (held) setWarning(false)
  }, [held])
  useEffect(() => {
    reportRegistrationDepositShown(address, kind)
  }, [address, kind])
  return (
    <>
      <div className="ww-send-to">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-send-to__copy"
          aria-label={`Copy deposit address ${address}`}
          title={address}
          disabled={!!held}
          onClick={() => (capacityWarning ? setWarning(true) : copy(address))}
        >
          <span className="ww-send-to__label">Send to</span>
          <span className="ww-send-to__value">{shorten(address)}</span>
          <span className="ww-send-to__icon" aria-live="polite">
            {copied ? (
              <Icon name="check-circle" size={16} color="var(--accent-green)" />
            ) : (
              <Icon name="copy" size={16} color="#fff" />
            )}
          </span>
        </button>
      </div>
      {note != null && <div className="ww-send-to__note">{note}</div>}
      {held && (
        <p className="ww-limit-reason" role="alert" data-testid="registration-over-limit">
          {OVER_LIMIT_COPY[held]}
        </p>
      )}
      {warning && (
        <OneTimeAddressWarning
          symbol=""
          capacityWarning={capacityWarning}
          privacy={false}
          onClose={() => setWarning(false)}
          onGotIt={() => {
            setWarning(false)
            if (!held) void copy(address)
          }}
        />
      )}
    </>
  )
}

interface PayTarget {
  address: Address
  token: Address
  chainId: number
  /** Base units; zero means the sender picks the amount. */
  total: bigint
  /** The ask is over a per-deposit limit, so no new payment starts. */
  overLimit?: OverLimit
  funding: RegistrationFunding
}

/** The network warning, then the deposit screen's connect row. */
export function DepositPayBlock({
  note,
  ...target
}: PayTarget & {
  /** Sits above the row, where the design puts the network warning. */
  note?: ReactNode
}) {
  return (
    <>
      {note}
      <ConnectedWalletPay {...target} />
    </>
  )
}

// Session-scoped: closing a sheet or disconnecting must not forget an in-flight payment.
// The target, not the payer or quoted amount, owns the lock across both registration surfaces.
type Payment = {
  state: "checking" | "sending" | "confirming" | "check" | "unknown" | "sent"
  hash?: Hex
}
const payments = new Map<string, Payment>()
const paymentListeners = new Set<() => void>()
function subscribePayments(listener: () => void) {
  paymentListeners.add(listener)
  return () => {
    paymentListeners.delete(listener)
  }
}
function setPayment(key: string, payment?: Payment) {
  if (payment) payments.set(key, payment)
  else payments.delete(key)
  paymentListeners.forEach((listener) => listener())
}

/**
 * The deposit screen's connect row: RainbowKit to connect, then one click transfers `total` from
 * the screened account. The sheet's own check spots the deposit landing.
 */
function ConnectedWalletPay({ address, token, chainId, total, overLimit, funding }: PayTarget) {
  const l1 = useL1Wallet({ expectedChainId: chainId })
  const { verdict, cleared, rescreen } = useScreenedAddress(l1.account, "deposit")
  const key = `${chainId}:${token.toLowerCase()}:${address.toLowerCase()}`
  const payment = useSyncExternalStore(subscribePayments, () => payments.get(key))
  const unknown = payment?.state === "unknown"
  const state = unknown ? "idle" : payment?.state ?? "idle"
  // The last check refused this payment; nothing was sent.
  const [refusal, setRefusal] = useState<string>()

  const pay = async () => {
    const current = payments.get(key)
    if (current && current.state !== "check" && current.state !== "unknown") return
    if (
      current?.state !== "check" &&
      (overLimit || !funding.canFund || !l1.account || !cleared || total <= 0n)
    ) {
      return
    }
    let hash = current?.hash
    let failed = false
    setRefusal(undefined)
    setPayment(key, { state: hash ? "confirming" : "checking", hash })
    try {
      const config = getConfig()
      if (config.l1ChainId !== chainId) throw new Error("Switch to the registration network first.")
      const publicClient = l1PublicClient(config)
      if (!hash) {
        const balance = await readL1DepositTokenBalance(l1.account!, token)
        if (balance.raw < total) {
          setPayment(key, undefined)
          setRefusal(
            `This wallet holds ${balance.display}, and this payment needs ${formatUnits(
              total,
              balance.decimals,
            )} ${balance.symbol}. Add ${
              balance.symbol
            } to it, or send from another wallet to the address above.`,
          )
          return
        }
        // A new read of the address's own bucket right before the wallet prompt. It reserves nothing.
        if (!funding.store) throw new FundingPreflightError("capacity", CAPACITY_UNCONFIRMED)
        await runFundingPreflight({ store: funding.store, required: funding.required })
        setPayment(key, { state: "sending" })
        const { walletClient, account, chain } = await getL1Clients(chainId, l1.account!)
        hash = await walletClient.writeContract({
          address: token,
          abi: erc20Abi,
          functionName: "transfer",
          args: [address, total],
          account,
          chain,
        })
      }
      setPayment(key, { state: "confirming", hash })
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        onReplaced: ({ reason, transaction }) => {
          hash = transaction.hash
          failed = reason !== "repriced"
        },
      })
      failed ||= receipt.status !== "success"
      if (failed) throw new Error(PAYMENT_FAILED)
      setPayment(key, { state: "sent", hash })
    } catch (e) {
      const timedOut = e instanceof WaitForTransactionReceiptTimeoutError
      const notFound = timedOut && !!hash && (await isUnknownTransaction(hash))
      // An RPC error or timeout does not prove failure: recheck a hash the network may know.
      setPayment(
        key,
        notFound ? { state: "unknown" } : hash && !failed ? { state: "check", hash } : undefined,
      )
      if (e instanceof FundingPreflightError) setRefusal(e.message)
      else if (failed) setRefusal(PAYMENT_FAILED)
      else if (timedOut) {
        if (!notFound) {
          showErrorModal({
            title: "Payment not confirmed yet",
            message:
              "The network has not confirmed your payment. Select Check payment status to check again.",
          })
        }
      } else if (isWalletDisconnect(e)) {
        showErrorModal({
          title: "Wallet disconnected",
          message: "Your wallet disconnected during the payment. Connect it again to pay.",
        })
      } else if (!isWalletRejection(e)) showReportableError(e, "registration:fund")
    }
  }

  // ponytail: an open amount has no one-click send; the connected wallet pays the address by hand.
  const title =
    state === "sent"
      ? "Payment sent"
      : state === "checking"
      ? "Checking network capacity…"
      : state === "sending"
      ? "Approve in your wallet…"
      : state === "confirming"
      ? "Confirming payment…"
      : state === "check"
      ? "Check payment status"
      : !l1.account
      ? "Connect your wallet"
      : total === 0n
      ? "Wallet connected"
      : `Pay from ${l1.walletName ?? "wallet"}`
  const subtitle = !l1.account
    ? "Use WalletConnect, Rainbow, or MetaMask"
    : total === 0n
    ? "Send any amount to the address above"
    : shortAddr(l1.account)
  // A payment already sent can still be rechecked; only a new one is held.
  const disabled =
    state !== "check" &&
    (state !== "idle" ||
      !!overLimit ||
      (!!l1.account && (!cleared || total === 0n || !funding.canFund)))
  const reason =
    state === "idle" && l1.account && total > 0n && !overLimit
      ? refusal ?? (unknown ? PAYMENT_UNKNOWN : funding.reason)
      : undefined
  return (
    <>
      <div className="ww-deposit__or">
        <hr className="ww-divider" />
        <span>or</span>
        <hr className="ww-divider" />
      </div>
      {l1.account && !cleared && (
        <ScreeningNotice
          verdict={verdict}
          checkingCopy="Checking your wallet…"
          blockedFallback="This wallet can't be used to pay. Connect a different one."
          errorCopy="Couldn't verify your wallet. Check your internet connection or try another wallet."
          onRetry={rescreen}
        />
      )}
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-deposit__connect"
        disabled={disabled}
        onClick={() => void (state === "check" || l1.account ? pay() : l1.connect())}
      >
        <span className="ww-deposit__connect-icon">
          <img src={connectIcon} alt="" width={24} height={24} />
        </span>
        <span className="ww-deposit__connect-text">
          <b>{title}</b>
          <span>{subtitle}</span>
        </span>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </button>
      {reason && (
        <p className="ww-capacity__reason" role="status" data-testid="registration-pay-reason">
          {reason}
        </p>
      )}
      {l1.account && state !== "sending" && (
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__disconnect"
          onClick={l1.disconnect}
        >
          Disconnect
        </button>
      )}
    </>
  )
}
