import { Modal } from "../../parts/Modal"
import { useRef, useState, type MutableRefObject } from "react"
import { Link } from "react-router-dom"
import {
  useDepositAdmission,
  useDepositShown,
} from "@obsidion/wallet-features/flows/registration/useDepositAdmission"
import type { Address } from "viem"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { RegistrationKind } from "@obsidion/core/types"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  fundsIn,
  isTerminalRegistrationPhase,
  sipaSweepAllowed,
  type PendingRegistrationRecord,
  type RegistrationStage,
  serviceStatus,
  reservedUntil,
  type L1ExitStage,
  registrationOverLimit,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { truncateMiddle } from "@obsidion/wallet-features/truncateMiddle"
import { useScreener, useStore } from "@obsidion/front-core/react"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { errorMessage } from "../../../errors/catalog"
import { useRegistrationStage } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useSipaRecord } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import {
  ConfirmationSheetDetailRow,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import {
  AddressRow,
  CopyableValue,
  DetectingRow,
  HashRow,
  useL1Links,
  whenLabel,
} from "../../parts/detailRows"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { useL1Wallet } from "../../../session/useL1Wallet"
import { useWalletPrompt, useWalletPromptStall } from "../../../session/walletPrompt"
import { WalletPromptNote } from "../../deposit/WalletPromptNote/WalletPromptNote"
import {
  isGateCancelled,
  openCeremonyGate,
} from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { PasskeyRefusal, type RefusalState } from "../../identity/PasskeyRefusal"
import { isPasskeyPolicyError } from "@obsidion/passkey-web"
import type { BrowserPasskey } from "../../../platform/browserPlatform"
import { GateStep } from "../../identity/PhoneSteps"
import { reusePasskeyAccount } from "@obsidion/wallet-features/flows/identity/passkeyAccount"
import { openScreenAttempt } from "@obsidion/wallet-features/flows/identity/screenAttempt"
import { reloadIfSessionSwitched } from "../../../session/sessionReload"
import { useAnalytics } from "../../../lib/analytics"
import { canManualRegistrationSweep } from "@obsidion/front-core"
import { selectRegistrationDeposit } from "@obsidion/wallet-features/flows/onboarding/registrationDepositView"
import { manualRegistrationSweep } from "@obsidion/wallet-features/flows/registration/registrationSweep"
import { askRules } from "../../../app/askRules"
import type { PasskeyAttempt } from "@obsidion/front-core"
import { useRegistrationRefunded } from "@obsidion/wallet-features/flows/registration/useRegistrationRefunded"
import { DepositProcessingNotice } from "../../deposit/DepositProcessingNotice/DepositProcessingNotice"
import exitCopy from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"
import { useSipaProcessing } from "@obsidion/wallet-features/flows/deposit/useSipaProcessing"
import { BroadcastStatusRow } from "../../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import {
  DepositAddressRow,
  DepositPayBlock,
  useRegistrationFunding,
} from "../steps/DepositAddress/DepositAddress"
import { AddressCapacityPanel } from "../../deposit/AddressCapacity"
import { ADDRESS_RECHECK_NOTE } from "@obsidion/wallet-features/limits/limitsCopy"
import { PendingLimitsLink, WalletAboutLimitsSheet } from "../../limits/AboutLimitsSheet"
import { sourceFromTarget } from "@obsidion/wallet-features/limits/capacitySources"
import {
  DepositLimitRows,
  type DepositTerms,
} from "../../deposit/DepositTermsRows/DepositTermsRows"
import { InfoButton } from "../../parts/InfoButton/InfoButton"
import { useScreenFlow } from "../../parts/useScreenFlow"
import type { LimitsTopic } from "@obsidion/wallet-features/limits/aboutLimitsView"
import { useSession } from "../../../session/session"
import type { RegistrationDepositDetail } from "@obsidion/wallet-features/flows/onboarding/useRegistrationDepositEntry"
import copy from "@obsidion/wallet-features/onboarding/RegistrationDepositDetailModal/RegistrationDepositDetailModal.copy"
import { fmt } from "../../../lib/fmt"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { WalletError, type WalletPromptToken } from "@obsidion/front-core"

/** Where the registration stands once a deposit is at the address, in the feed's words. */
export function registrationDepositStatus(
  tag: string,
  stage: RegistrationStage,
): {
  label: string
  badge: StatusBadgeStyle
} {
  if (stage === "registered") return { label: copy.status.registered, badge: "pending" }
  if (stage === "claiming" || stage === "crediting")
    return { label: copy.status.confirming, badge: "pending" }
  if (fundsIn(stage)) return { label: fmt(copy.status.registering, { tag }), badge: "pending" }
  return { label: copy.status.received, badge: "pending" }
}

/** The sweep that emptied the SIPA: the record's, else the one the rail saw. */
function useSweepTx(record: PendingRegistrationRecord) {
  const session = useSession()
  const rail = useSipaRecord(session, record.sipaAddress)
  return record.sweepTxHash ?? rail?.sweepTxHash
}

/**
 * Registration-deposit detail, the registration counterpart of DepositDetailModal: the amount and
 * where the registration stands, over the same facts a deposit shows (funder, funding and sweep
 * transactions with explorer links, the address) plus the terms the claim carried. While the
 * address still needs funds, the pay QR and copyable address render right here.
 */
export function RegistrationDepositDetailModal({
  record,
  terms,
  funding,
  sweepFee,
  amount,
  deposited,
  fee,
  feeWaived,
  pay: ask,
  onClose,
}: RegistrationDepositDetail) {
  const { l1TxUrl } = useL1Links()
  const session = useSession()
  const feeSymbol =
    useDepositTokens(session, "registration")?.settlement.symbol ?? WALLET_TOKEN_SYMBOL
  const depositAdmitted = useDepositAdmission(session, record)
  const seen = useDepositShown(session, record)
  const refunded = useRegistrationRefunded(session, record)
  const stage = useRegistrationStage(session, record)
  const deposit = useSipaRecord(session, record.sipaAddress)
  const loaded = useStore(session.sipaDeposits.view, (set) => set.loaded)
  const { needsRefund, publishing, pay, addressOffered } = selectRegistrationDeposit(
    record,
    terms,
    stage,
    { depositAdmitted, refunded, seen, deposit, loaded, pay: ask },
    sweepFee,
  )
  const status = needsRefund
    ? { label: copy.status.refund, badge: "pending" as const }
    : stage && registrationDepositStatus(record.tag, stage)
  const fundingTxHash = record.fundingTxHash ?? funding?.txHash
  const { shown: processing, capacityKey } = useSipaProcessing(session, record.sipaAddress)
  const sweepTxHash = useSweepTx(record)
  const now = useStore(session.page.wallClock)
  // The manual sweep's passkey attempt: closing the modal is the user's cancel of it.
  const sweepAttempt = useRef<PasskeyAttempt<BrowserPasskey> | undefined>(undefined)
  const close = () => {
    sweepAttempt.current?.userCancelled()
    onClose()
  }
  // Unknown while the withdrawals load; the row that opens this waits for them too.
  if (!stage || !status) return null
  const holdEnds = isTerminalRegistrationPhase(record.phase) ? undefined : reservedUntil(terms, now)
  return (
    <Modal variant="bare" label={copy.label} onClose={close}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 8,
        }}
      >
        <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
          {copy.title}
        </span>
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={close} />
      </div>
      <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
        <div style={{ fontSize: 36, fontWeight: 700 }}>{amount || copy.amountFallback}</div>
        <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
          <StatusBadge label={status.label} badgeStyle={status.badge} />
        </div>
      </div>
      {processing && (
        <DepositProcessingNotice
          sipaAddress={record.sipaAddress}
          state={processing}
          symbol={feeSymbol}
          help={(detail) => (
            <PendingLimitsLink
              sipaAddress={record.sipaAddress}
              capacityKey={capacityKey}
              settlementSymbol={feeSymbol}
              detail={detail}
            />
          )}
        />
      )}
      <ConfirmationSheetDetailRow
        label={copy.rows.name}
        value={fmt(copy.rows.tag, { tag: record.tag })}
      />
      <ConfirmationSheetDetailRow
        label={copy.rows.started}
        value={whenLabel(record.startTime, now)}
      />
      {record.fundedAt !== undefined && (
        <ConfirmationSheetDetailRow
          label={copy.rows.seen}
          value={whenLabel(record.fundedAt, now)}
        />
      )}
      {record.sweptAt !== undefined && (
        <ConfirmationSheetDetailRow
          label={copy.rows.swept}
          value={whenLabel(record.sweptAt, now)}
        />
      )}
      {deposited === undefined ? (
        <DetectingRow label={copy.rows.deposited} />
      ) : (
        <ConfirmationSheetDetailRow
          label={copy.rows.deposited}
          value={<span data-testid="registration-detail-deposited">{deposited}</span>}
        />
      )}
      {fee && (
        <ConfirmationSheetDetailRow
          label={copy.rows.fee}
          value={
            <span data-testid="registration-detail-fee">
              {feeWaived ? fmt(copy.rows.feeWaived, { fee }) : fee}
            </span>
          }
        />
      )}
      {holdEnds !== undefined && (
        <ConfirmationSheetDetailRow label={copy.rows.reserved} value={whenLabel(holdEnds, now)} />
      )}
      <ConfirmationSheetDetailRow
        label={copy.rows.address}
        value={
          addressOffered ? (
            <CopyableValue clock={session.page} text={record.sipaAddress} />
          ) : (
            <span title={record.sipaAddress} data-testid="registration-detail-address">
              {truncateMiddle(record.sipaAddress, 12)}
            </span>
          )
        }
      />
      {publishing && <BroadcastStatusRow address={record.sipaAddress} />}
      {/* Where the funds came from identifies the deposit, so both rows hold their place
          until the Transfer log read lands. */}
      {funding ? (
        <AddressRow label={copy.rows.funder} address={funding.from} />
      ) : (
        <DetectingRow label={copy.rows.funder} />
      )}
      {fundingTxHash ? (
        <HashRow label={copy.rows.funding} hash={fundingTxHash} url={l1TxUrl(fundingTxHash)} />
      ) : (
        <DetectingRow label={copy.rows.funding} />
      )}
      {sweepTxHash && (
        <HashRow label={copy.rows.sweep} hash={sweepTxHash} url={l1TxUrl(sweepTxHash)} />
      )}
      {pay && <PayAtAddress address={record.sipaAddress as Address} pay={pay} />}
      <p className="zkm-type-body-sm" style={{ color: "var(--text-secondary)", marginTop: 12 }}>
        {record.retiredAt === undefined ? copy.sweepNote : copy.retired}
      </p>
      {(depositAdmitted || refunded) && record.phase === "awaiting_deposit" && (
        <p className="zkm-type-body-sm" style={{ color: "var(--text-secondary)", marginTop: 12 }}>
          {needsRefund
            ? refunded
              ? copy.admitted.recovered
              : copy.admitted.recover
            : copy.admitted.pending}{" "}
          <Link to={`/claim/${record.tag}?recovery=1`} onClick={onClose}>
            {needsRefund
              ? refunded
                ? copy.admitted.register
                : copy.admitted.recoverAction
              : copy.admitted.check}
          </Link>
        </p>
      )}
      {!needsRefund && canManualRegistrationSweep(record) && (
        <ManualSweepAction record={record} attempt={sweepAttempt} showReason={false} />
      )}
    </Modal>
  )
}

/** The address and the pay action, held when the ask is over a per-deposit limit. */
function PayAtAddress({
  address,
  pay,
}: {
  address: Address
  pay: {
    token: Address
    chainId: number
    total: bigint
    tokenSymbol: string
    kind?: RegistrationKind
    heldToken?: Address
    terms?: DepositTerms
  }
}) {
  const session = useSession()
  const { network } = session.page.config
  const decimals = tokenDecimalsForNetwork(network)
  const feeSymbol = useDepositTokens(session, "registration")?.settlement.symbol ?? pay.tokenSymbol
  const overLimit = registrationOverLimit({
    token: pay.token,
    chainId: pay.chainId,
    decimals,
    askAtomic: pay.total,
  })
  const [aboutLimits, setAboutLimits] = useState<LimitsTopic>()
  const { capacity, view, hold, capacityWarning, funding } = useRegistrationFunding({
    address,
    askAtomic: pay.total,
    decimals,
    tokenSymbol: pay.tokenSymbol,
  })
  return (
    <div style={{ marginTop: 16 }}>
      <DepositAddressRow
        address={address}
        overLimit={overLimit}
        capacityHold={hold}
        capacityWarning={capacityWarning}
      />
      <AddressCapacityPanel
        view={view}
        onRetry={capacity.retry}
        onAboutLimits={() => setAboutLimits("capacity")}
      />
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic={aboutLimits}
          details={{ capacity: <p className="ww-about-limits__note">{ADDRESS_RECHECK_NOTE}</p> }}
          capacity={sourceFromTarget(capacity)}
          settlementSymbol={feeSymbol}
          onClose={() => setAboutLimits(undefined)}
        />
      )}
      <DepositLimitRows
        info={<InfoButton label={copy.limitInfo} onClick={() => setAboutLimits("limit")} />}
      />
      <DepositPayBlock
        address={address}
        token={pay.token}
        chainId={pay.chainId}
        total={pay.total}
        heldToken={pay.heldToken}
        terms={pay.terms}
        overLimit={overLimit}
        funding={funding}
      />
    </div>
  )
}

const SWEEP_STAGE_LABELS: Record<L1ExitStage, string> = {
  "signing": copy.sweepStage.signing,
  "awaiting-browser": copy.sweepStage.browser,
  "confirming": copy.sweepStage.confirming,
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
  attempt: MutableRefObject<PasskeyAttempt<BrowserPasskey> | undefined>
  /** Whether to say why the sweep is held; false where the surface already states the reason. */
  showReason?: boolean
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const feeSymbol =
    useDepositTokens(session, "registration")?.settlement.symbol ?? WALLET_TOKEN_SYMBOL
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const screener = useScreener()
  const ceremony = useScreenFlow(session, (latest) => openCeremonyGate(latest))
  const { gate, cancel: cancelGate } = ceremony
  const gateState = useStore(ceremony.state)
  // Closing the modal is the user's cancel: a sign-in still short of its keys must not go on to
  // sweep, whether it is at a prompt or adopting the key this tab already holds. The close has
  // already marked that cancel; any other removal is only an unmount.
  const op = useScreenFlow({ attempt, cancel: cancelGate }, (latest) => openScreenAttempt(latest))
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
  const { state: processing, capacityKey } = useSipaProcessing(session, record.sipaAddress)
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
    if (!walletBuilt) {
      setError(copy.walletStarting)
      return
    }
    if (prompt.openElsewhere) {
      setError(errorMessage(new WalletError("wallet.promptOpen")))
      return
    }
    let request: WalletPromptToken | undefined
    // Confirming means the wallet answered; the slot frees before the receipt lands.
    const onStage = (next: L1ExitStage) => {
      setStage(next)
      if (next === "confirming") prompt.settle(request)
    }
    try {
      request = prompt.begin()
      setStage("passkey")
      const signal = op.begin()
      const signIn = session.page.platform.passkey.passkeyTelemetry.begin({
        ceremony: "unlock",
        flow: "deposit",
      })
      attempt.current = signIn
      const obsidionWallet = await session.wallet.ready(signal)
      const keys = await signIn.run((scope) =>
        reusePasskeyAccount(
          obsidionWallet,
          session.page.signInDeps(session),
          record.l2Address,
          undefined,
          gate,
          signal,
          scope,
        ),
      )
      if (reloadIfSessionSwitched(session, record.l2Address)) return
      const opts = isDesktopL1SubmitActive() ? { destination: destination as Address } : {}
      // The paid address (typed destination or the connected account) is only known once the
      // channel resolves, so it is screened at submit rather than in the form.
      await manualRegistrationSweep(session, record, {
        rules: askRules,
        keys,
        ...opts,
        screen: (a) => screener.screen(a),
        onStage,
        onNotice: setNotice,
      })
      setStage("idle")
    } catch (err) {
      setStage("idle")
      if (err instanceof WalletError && err.code === "wallet.promptOpen") {
        setError(errorMessage(err))
        return
      }
      if (isGateCancelled(err) || prompt.cancelled(request)) return
      actionFailed(analytics.fireEvent, "registration_deposit", err)
      if (isPasskeyPolicyError(err)) {
        setRefusal({ name: err.name, message: errorMessage(err) })
        return
      }
      setError(errorCopy(err) ?? copy.sweepFailed)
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
          symbol={feeSymbol}
          help={(detail) => (
            <PendingLimitsLink
              sipaAddress={record.sipaAddress}
              capacityKey={capacityKey}
              settlementSymbol={feeSymbol}
              detail={detail}
            />
          )}
        />
      )}
      {stage === "destination" && (
        <input
          className="ww-manual-sweep__destination"
          placeholder={copy.destination}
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
              ? notice ?? copy.passkey
              : SWEEP_STAGE_LABELS[stage as L1ExitStage]
            : copy.sweep}
        </button>
      )}
      {stalled && <WalletPromptNote walletName={l1.walletName} onCancel={cancelPrompt} />}
      {!refusal && !busy && (
        <p
          className="zkm-type-body-sm"
          data-testid="manual-sweep-privacy"
          style={{ color: "var(--text-secondary)", marginTop: 6 }}
        >
          {exitCopy.selfSweepPrivacy}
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
          {copy.connectFirst}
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
