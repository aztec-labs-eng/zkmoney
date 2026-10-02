import { Modal } from "../../ui/Modal"
import { useEffect, useRef, useState, type MutableRefObject } from "react"
import { Link } from "react-router-dom"
import { useDepositAdmission } from "../identity/admission"
import type { Address } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { RegistrationKind } from "@obsidion/core/types"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  depositOwed,
  fundsIn,
  isTerminalRegistrationPhase,
  sipaSweepAllowed,
  useAztecContext,
  useScreener,
  type PendingRegistrationRecord,
  type RegistrationStage,
} from "@obsidion/front-core"
import { useRegistrationStage } from "./openRegistration"
import { readSweepEvents } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { AddressRow, DetectingRow, HashRow, l1TxUrl, whenLabel } from "../../ui/detailRows"
import { useCopy } from "../../ui/hooks"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { useL1Wallet } from "../deposit/l1Wallet"
import type { L1ExitStage } from "../deposit/sipaRecovery"
import {
  useWalletPrompt,
  useWalletPromptStall,
  WalletPromptNote,
  WalletPromptOpenError,
  type WalletPromptToken,
} from "../deposit/walletPrompt"
import { isGateCancelled, useCeremonyGate } from "../identity/ceremonyGate"
import { PasskeyRefusal, type RefusalState } from "../identity/PasskeyRefusal"
import { isPasskeyPolicyError, type PasskeyAttemptHandle } from "@obsidion/passkey-web"
import { GateStep } from "../identity/PhoneSteps"
import { reusePasskeyAccount } from "./oxideOnboarding"
import { failureCode, fireEvent } from "../../lib/analytics"
import { passkeyTelemetry } from "../../lib/passkeyTelemetry"
import { canManualRegistrationSweep, manualRegistrationSweep } from "./registrationSweep"
import {
  depositChainLabel,
  reservedUntil,
  type RegistrationTerms,
  type SweepDeductions,
} from "./registrationTerms"
import { registrationNeedsRefund, useRegistrationRefunded } from "./registrationQuoteRecovery"
import { DepositProcessingNotice } from "../deposit/DepositProcessingNotice"
import { SELF_SWEEP_PRIVACY } from "../deposit/DepositExitModal"
import { useSipaProcessing } from "../deposit/sipaProcessing"
import { depositTokensFor } from "../deposit/loadDepositFacts"
import { AddressCard } from "../deposit/addressSheetParts"
import { useDepositArrivalMinutes } from "../deposit/depositArrival"
import { buildErc20TransferUriWithoutAmount } from "../requests/eip681"
import { useOweRegistrationBroadcast } from "../broadcasts/useOweRegistrationBroadcast"
import {
  DepositPayBlock,
  RegistrationAddressCard,
  registrationOverLimit,
  useRegistrationFunding,
} from "./steps/DepositAddress"
import { PendingLimitsLink } from "../limits/AboutLimitsSheet"
import type { DepositTerms } from "./steps/DepositTermsRows"
import { RegistrationLimits } from "./RegistrationSheet"
import type { RegistrationFunding } from "./registrationFunding"
import { registrationAddressPublished } from "./webRegistration"

/** Where the registration stands once a deposit is at the address, in the feed's words. */
export function registrationDepositStatus(
  tag: string,
  stage: RegistrationStage,
): {
  label: string
  badge: StatusBadgeStyle
} {
  if (stage === "registered") return { label: "Registered, funds on the way", badge: "pending" }
  if (stage === "claiming" || stage === "crediting")
    return { label: "Confirming on-chain", badge: "pending" }
  if (fundsIn(stage)) return { label: `Registering @${tag}`, badge: "pending" }
  return { label: "Deposit received, waiting for the sweep", badge: "pending" }
}

/** The sweep that emptied the SIPA, read from its own Sweep log when the record never stamped it. */
function useSweepTx(record: PendingRegistrationRecord) {
  const [txHash, setTxHash] = useState<string>()
  const sipa = record.sipaAddress
  const known = record.sweepTxHash
  useEffect(() => {
    if (known) return
    let live = true
    readSweepEvents(l1PublicClient(getConfig()) as never, sipa as never)
      .then((sweeps) => {
        const first = sweeps[0]
        if (live && first) setTxHash(first.txHash)
      })
      .catch((err) => console.warn("sweep read failed", err))
    return () => {
      live = false
    }
  }, [sipa, known])
  return known ?? txHash
}

/**
 * Registration-deposit detail, the registration counterpart of DepositDetailModal: the amount and
 * where the registration stands, over the same facts a deposit shows (funder, funding and sweep
 * transactions with explorer links) plus the terms the claim carried, and the address on its card.
 * While the address still needs funds the card carries the code, the pay pill and the drawer.
 */
export function RegistrationDepositDetailModal({
  record,
  terms,
  funding,
  sweepFee,
  deductions,
  amount,
  deposited,
  feeLabel,
  cutLabel,
  pay,
  onClose,
}: {
  record: PendingRegistrationRecord
  terms: RegistrationTerms | null
  /** Undefined while the funding read is out; null when nothing reached the address. The gross row
   *  waits for a value. */
  funding?: RegistrationFunding | null
  /** The relayer's cut on a sweep, and the portal's. Undefined until they are known; the refund
   *  verdict waits on them rather than guessing. */
  sweepFee?: bigint
  deductions?: SweepDeductions
  /** Headline figure, as the feed row shows it: the credit the sweep produces. */
  amount: string
  /** What the sender actually put at the address (gross), when known. */
  deposited?: string
  /** The fee the deposit covers; an earned tag's says the tag price was waived. Absent until the
   *  schedule that prices it is known. */
  feeLabel?: string
  /** Portal cut that funds sponsored gas. */
  cutLabel?: string
  /** Set while the address still needs funds: the card takes the code and the pay pill. */
  pay?: Pay
  onClose: () => void
}) {
  const depositAdmitted = useDepositAdmission(record)
  const refunded = useRegistrationRefunded(record)
  const stage = useRegistrationStage(record)
  const needsRefund = registrationNeedsRefund(
    record,
    terms,
    depositAdmitted || refunded,
    sweepFee,
    deductions?.fpcCut,
  )
  const status = needsRefund
    ? { label: "Refund needed for earned price", badge: "pending" as const }
    : registrationDepositStatus(record.tag, stage)
  // The detail shows the address, so it owes the address's broadcast; one whose deposit must be
  // recovered instead is not published.
  useOweRegistrationBroadcast(record, !needsRefund)
  const fundingTxHash = record.fundingTxHash ?? funding?.txHash
  const { shown: processing, capacityKey } = useSipaProcessing(record.sipaAddress)
  const { copied, copy } = useCopy()
  const sweepTxHash = useSweepTx(record)
  // The manual sweep's passkey attempt: closing the modal is the user's cancel of it.
  const sweepAttempt = useRef<PasskeyAttemptHandle | undefined>(undefined)
  const close = () => {
    sweepAttempt.current?.userCancelled()
    onClose()
  }
  // While the address still takes funds its card carries the code, under the limits and capacity
  // gates, and without an ask the card shows the address and offers no copy; once funds are in or
  // going back the card only copies, and shows no code.
  const fundingOpen = depositOwed(stage) && !depositAdmitted && !needsRefund
  const holdEnds = isTerminalRegistrationPhase(record.phase)
    ? undefined
    : reservedUntil(terms, Date.now())
  return (
    <Modal variant="bare" label="Registration deposit details" onClose={close}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 8,
        }}
      >
        <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
          Registration deposit
        </span>
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
      </div>
      <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
        <div style={{ fontSize: 36, fontWeight: 700 }}>{amount}</div>
        <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
          <StatusBadge label={status.label} badgeStyle={status.badge} />
        </div>
      </div>
      {processing && (
        <DepositProcessingNotice
          sipaAddress={record.sipaAddress}
          state={processing}
          symbol={depositTokensFor(getConfig().network)[0]?.symbol ?? WALLET_TOKEN_SYMBOL}
          help={(detail) => (
            <PendingLimitsLink
              sipaAddress={record.sipaAddress}
              capacityKey={capacityKey}
              settlementSymbol={
                depositTokensFor(getConfig().network)[0]?.symbol ?? WALLET_TOKEN_SYMBOL
              }
              detail={detail}
            />
          )}
        />
      )}
      <ConfirmationSheetDetailRow label="Name" value={`${record.tag}.zk.money`} />
      <ConfirmationSheetDetailRow label="Started" value={whenLabel(record.startTime)} />
      {record.fundedAt !== undefined && (
        <ConfirmationSheetDetailRow label="Deposit seen" value={whenLabel(record.fundedAt)} />
      )}
      {record.sweptAt !== undefined && (
        <ConfirmationSheetDetailRow label="Swept" value={whenLabel(record.sweptAt)} />
      )}
      {deposited === undefined ? (
        <DetectingRow label="Deposited" />
      ) : (
        <ConfirmationSheetDetailRow
          label="Deposited"
          value={<span data-testid="registration-detail-deposited">{deposited}</span>}
        />
      )}
      {feeLabel && (
        <ConfirmationSheetDetailRow
          label="Registration fee"
          value={<span data-testid="registration-detail-fee">{feeLabel}</span>}
        />
      )}
      {cutLabel && (
        <ConfirmationSheetDetailRow
          label="Gas sponsorship"
          value={<span data-testid="registration-detail-cut">{cutLabel}</span>}
        />
      )}
      {holdEnds !== undefined && (
        <ConfirmationSheetDetailRow label="Reserved until" value={whenLabel(holdEnds)} />
      )}
      {/* Where the funds came from identifies the deposit, so both rows hold their place
          until the Transfer log read lands. */}
      {funding ? (
        <AddressRow label="Funder" address={funding.from} />
      ) : (
        <DetectingRow label="Funder" />
      )}
      {fundingTxHash ? (
        <HashRow label="Funding transaction" hash={fundingTxHash} url={l1TxUrl(fundingTxHash)} />
      ) : (
        <DetectingRow label="Funding transaction" />
      )}
      {sweepTxHash && (
        <HashRow label="Sweep transaction" hash={sweepTxHash} url={l1TxUrl(sweepTxHash)} />
      )}
      {pay && fundingOpen ? (
        <PayAtAddress record={record} pay={pay} />
      ) : (
        <AddressCard
          address={record.sipaAddress}
          icon={depositTokensFor(getConfig().network)[0].icon}
          networkName={depositChainLabel(getConfig())}
          canCopy={!fundingOpen}
          onCopy={() => void copy(record.sipaAddress)}
          copied={copied}
        />
      )}
      <p className="zkm-type-body-sm" style={{ color: "var(--text-secondary)", marginTop: 12 }}>
        The sweep registers the name and bridges what is left after the fee into this wallet.
      </p>
      {(depositAdmitted || refunded) && record.phase === "awaiting_deposit" && (
        <p className="zkm-type-body-sm" style={{ color: "var(--text-secondary)", marginTop: 12 }}>
          {needsRefund
            ? refunded
              ? "This deposit was recovered. Register again at the earned price."
              : "Your wallet is open. Recover this deposit before registering at the earned price. Do not send more to this address."
            : "Your deposit opened the wallet. Registration is still pending. Do not send another deposit."}{" "}
          <Link to={`/claim/${record.tag}?recovery=1`} onClick={onClose}>
            {needsRefund
              ? refunded
                ? "Register at earned price"
                : "Recover registration deposit"
              : "Check registration status"}
          </Link>
        </p>
      )}
      {!needsRefund && canManualRegistrationSweep(record) && (
        <ManualSweepAction record={record} attempt={sweepAttempt} showReason={false} />
      )}
    </Modal>
  )
}

interface Pay {
  token: Address
  chainId: number
  total: bigint
  tokenSymbol: string
  kind?: RegistrationKind
  /** The token already at the address; a top-up stays in it. */
  heldToken?: Address
  /** What `total` covers, for a first payment; a top-up's drawer names the total alone. */
  terms?: DepositTerms
}

/** The card with the pay pill and the terms under it, as the registration sheet shows them. */
function PayAtAddress({ record, pay }: { record: PendingRegistrationRecord; pay: Pay }) {
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const arrivalMinutes = useDepositArrivalMinutes(obsidionWallet?.node, config)
  const address = record.sipaAddress as Address
  const decimals = tokenDecimalsForNetwork(config.network)
  const coin = depositTokensFor(config.network)[0]
  const overLimit = registrationOverLimit({
    token: pay.token,
    chainId: pay.chainId,
    decimals,
    askAtomic: pay.total,
  })
  const registration = useRegistrationFunding({
    address,
    askAtomic: pay.total,
    decimals,
    tokenSymbol: pay.tokenSymbol,
  })
  return (
    <div style={{ marginTop: 16 }}>
      <RegistrationAddressCard
        address={address}
        qrUri={buildErc20TransferUriWithoutAmount({
          token: coin.address ?? pay.token,
          chainId: pay.chainId,
          to: address,
        })}
        icon={coin.icon}
        networkName={depositChainLabel(config)}
        kind={pay.kind}
        publishing={!registrationAddressPublished(record)}
        overLimit={overLimit}
        capacityHold={registration.hold}
        capacityWarning={registration.capacityWarning}
        action={
          <DepositPayBlock
            compact
            address={address}
            token={pay.token}
            chainId={pay.chainId}
            total={pay.total}
            heldToken={pay.heldToken}
            terms={pay.terms}
            overLimit={overLimit}
            funding={registration.funding}
          />
        }
      />
      <RegistrationLimits
        terms={
          pay.terms ?? {
            total: pay.total,
            tokenSymbol: pay.tokenSymbol,
            tokenDecimals: decimals,
            kind: pay.kind,
            scheduleUnavailable: true,
          }
        }
        address={address}
        registration={registration}
        arrivalMinutes={arrivalMinutes}
      />
    </div>
  )
}

const SWEEP_STAGE_LABELS: Record<L1ExitStage, string> = {
  "signing": "Waiting for your wallet…",
  "awaiting-browser": "Finish in your browser…",
  "confirming": "Confirming…",
}

/**
 * The small escape hatch: submit the registration sweep yourself instead of waiting for a relayer.
 * One passkey assertion recovers the keys; manual skips the relayer, never the fee.
 */
export function ManualSweepAction({
  record,
  attempt,
  showReason = true,
}: {
  record: PendingRegistrationRecord
  /** This action's passkey attempt, held where the modal's close can mark it. */
  attempt: MutableRefObject<PasskeyAttemptHandle | undefined>
  /** Whether to say why the sweep is held; false where the surface already states the reason. */
  showReason?: boolean
}) {
  const { obsidionWallet } = useAztecContext()
  const screener = useScreener()
  const { gate, state: gateState, cancel: cancelGate } = useCeremonyGate()
  // Closing the modal is the user's cancel: a sign-in still short of its keys must not go on to
  // sweep, whether it is at a prompt or adopting the key this tab already holds. The close has
  // already marked that cancel; any other removal is only an unmount.
  const op = useRef<AbortController | undefined>(undefined)
  useEffect(
    () => () => {
      attempt.current?.unmounted()
      cancelGate()
      op.current?.abort()
    },
    [attempt, cancelGate],
  )
  const [stage, setStage] = useState<"idle" | "destination" | "passkey" | L1ExitStage>("idle")
  const [destination, setDestination] = useState("")
  const [notice, setNotice] = useState<string>()
  const [error, setError] = useState<string>()
  const [refusal, setRefusal] = useState<RefusalState>()
  const [nudged, setNudged] = useState(false)
  const l1 = useL1Wallet()
  const busy = stage !== "idle" && stage !== "destination"
  const prompt = useWalletPrompt()
  const stalled = useWalletPromptStall(stage === "signing")
  // Back to idle; the sweep the wallet still holds is handled when it answers.
  const cancelPrompt = () => {
    prompt.cancel()
    setStage("idle")
  }
  // Capacity gates the sweep live; recovery never waits on it.
  const { state: processing, capacityKey } = useSipaProcessing(record.sipaAddress)
  const sweepBlocked = !sipaSweepAllowed(processing)

  const run = async () => {
    setError(undefined)
    setNotice(undefined)
    setRefusal(undefined)
    if (isDesktopL1SubmitActive() && stage !== "destination") {
      setStage("destination")
      return
    }
    // Ask for the wallet before the passkey, not after it.
    if (!isDesktopL1SubmitActive() && !l1.account) {
      setNudged(true)
      void l1.connect()
      return
    }
    if (!obsidionWallet) {
      setError("The wallet is still starting. Try again in a moment.")
      return
    }
    if (prompt.openElsewhere) {
      setError(prompt.openElsewhere)
      return
    }
    let request: WalletPromptToken | undefined
    try {
      request = prompt.begin()
      setStage("passkey")
      op.current?.abort()
      op.current = new AbortController()
      const signal = op.current.signal
      const signIn = passkeyTelemetry.begin({ ceremony: "unlock", flow: "deposit" })
      attempt.current = signIn
      const keys = await signIn.run((own) =>
        reusePasskeyAccount(obsidionWallet, record.l2Address, undefined, gate, signal, own),
      )
      const opts = isDesktopL1SubmitActive() ? { destination: destination as Address } : {}
      // The paid address (typed destination or the connected account) is only known once the
      // channel resolves, so it is screened at submit rather than in the form.
      await manualRegistrationSweep(record, {
        keys,
        ...opts,
        screen: (a) => screener.screen(a),
        onStage: setStage,
        onNotice: setNotice,
      })
      setStage("idle")
    } catch (err) {
      setStage("idle")
      if (err instanceof WalletPromptOpenError) {
        setError(err.message)
        return
      }
      if (isGateCancelled(err) || prompt.cancelled(request)) return
      fireEvent("action_failed", { action: "registration_deposit", code: failureCode(err) })
      if (isPasskeyPolicyError(err)) {
        setRefusal({ name: err.name, message: err.message })
        return
      }
      setError(err instanceof Error ? err.message.split("\n")[0] : "The sweep didn't go through.")
    } finally {
      prompt.settle(request)
    }
  }

  if (gateState.kind === "awaiting-action") {
    return (
      <GateStep
        state={gateState}
        onCancel={() => {
          attempt.current?.userCancelled()
          cancelGate()
        }}
      />
    )
  }

  return (
    <div style={{ marginTop: 10, textAlign: "center" }}>
      {sweepBlocked && showReason && processing && (
        <DepositProcessingNotice
          sipaAddress={record.sipaAddress}
          state={processing}
          symbol={depositTokensFor(getConfig().network)[0]?.symbol ?? WALLET_TOKEN_SYMBOL}
          help={(detail) => (
            <PendingLimitsLink
              sipaAddress={record.sipaAddress}
              capacityKey={capacityKey}
              settlementSymbol={
                depositTokensFor(getConfig().network)[0]?.symbol ?? WALLET_TOKEN_SYMBOL
              }
              detail={detail}
            />
          )}
        />
      )}
      {stage === "destination" && (
        <input
          className="ww-manual-sweep__destination"
          placeholder="Ethereum address for the network tip"
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
        />
      )}
      {!refusal && (
        <button
          type="button"
          className="zkm-btn-reset ww-deposit-actions__link"
          data-testid="manual-sweep"
          onClick={() => void run()}
          disabled={busy || sweepBlocked || (stage === "destination" && !destination)}
        >
          {busy
            ? stage === "passkey"
              ? notice ?? "Confirm your passkey…"
              : SWEEP_STAGE_LABELS[stage as L1ExitStage]
            : "Sweep manually"}
        </button>
      )}
      {stalled && <WalletPromptNote walletName={l1.walletName} onCancel={cancelPrompt} />}
      {!refusal && !busy && (
        <p
          className="zkm-type-body-sm"
          data-testid="manual-sweep-privacy"
          style={{ color: "var(--text-secondary)", marginTop: 6 }}
        >
          {SELF_SWEEP_PRIVACY}
        </p>
      )}
      {refusal && (
        <PasskeyRefusal
          error={refusal}
          onRetry={() => void run()}
          testId="manual-sweep-refused"
          retryTestId="manual-sweep-retry"
        />
      )}
      {nudged && !l1.account && (
        <p role="alert" className="zkm-type-body-sm" data-testid="manual-sweep-connect-first">
          Connect wallet first.
        </p>
      )}
      {error && (
        <p
          className="zkm-type-body-sm"
          data-testid="manual-sweep-error"
          style={{ color: "var(--accent-red, #e5484d)", marginTop: 6 }}
        >
          {error}
        </p>
      )}
    </div>
  )
}
