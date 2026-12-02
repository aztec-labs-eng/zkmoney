import { Modal } from "../../parts/Modal"
import { shortL1Addr } from "../../parts/format"
/**
 * The two exits from a deposit the relayer has not moved, behind one surface: finish the sweep
 * yourself (funds continue into the private balance, the deposit fee comes back) or recover
 * (`recoverERC20` / `recoverETH` sends them back out to an L1 address). A stuck deposit offers both, sweep first;
 * one no sweep can ever move offers recovery alone.
 *
 * In a browser the connected wallet both pays and is paid; in the desktop launcher there is no
 * injected wallet, so the paid address is typed and the transaction is approved on a helper page in
 * the user's default browser.
 */
import { useState } from "react"
import { isAddress, type Address, type Hex } from "viem"
import {
  depositAmounts,
  isNativeEth,
  sipaSweepAllowed,
  type SipaDeposit,
  type SipaFundingToken,
  type L1ExitStage,
  settlementDecimals,
  settlementSymbol,
  settlementToken,
  type RecoveryReason,
  registrationRecordForSipa,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  PrimaryGradientButton,
  Spinner,
  TextField,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { HashRow, l1Links, whenLabel } from "../../parts/detailRows"
import { useCopy } from "../../parts/hooks"
import { ScreeningNotice, useScreenedAddress } from "../../parts/screening"
import { PasskeyRefusal } from "../../identity/PasskeyRefusal"
import { GateStep } from "../../identity/PhoneSteps"
import { openCeremonyGate } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { useL1Wallet } from "../../../session/useL1Wallet"
import { unsweepableCopy } from "@obsidion/wallet-features/deposit/unsweepableCopy"
import { depositAddressRetired } from "@obsidion/wallet-features/flows/registration/registrationSurfaces"
import { useWalletPromptStall } from "../../../session/walletPrompt"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { WalletPromptNote } from "../WalletPromptNote/WalletPromptNote"
import { DepositProcessingNotice } from "../DepositProcessingNotice/DepositProcessingNotice"
import { useSipaProcessing } from "@obsidion/wallet-features/flows/deposit/useSipaProcessing"
import { heldDepositLine } from "@obsidion/wallet-features/deposit/processingCopy"
import { PendingLimitsLink } from "../../limits/AboutLimitsSheet"
import { useRowTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import { useSession } from "../../../session/session"
import styles from "./DepositExitModal.module.css"
import copy from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"
import { fmt } from "../../../lib/fmt"
import {
  depositExits,
  openDepositExitFlow,
  refusedNote,
  type ExitAction,
} from "@obsidion/wallet-features/flows/deposit/depositExitFlow"
import { askRules } from "../../../app/askRules"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"

const STAGE_LABEL: Record<ExitAction, Record<L1ExitStage, string>> = {
  sweep: {
    "signing": copy.stage.sweep.signing,
    "awaiting-browser": copy.stage.sweep.browser,
    "confirming": copy.stage.confirming,
  },
  recover: {
    "signing": copy.stage.recover.signing,
    "awaiting-browser": copy.stage.recover.browser,
    "confirming": copy.stage.confirming,
  },
}

/** How long the deposit has been waiting: "12m" under the hour, "3h 05m" over it. */
export function waitedLabel(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  return hours
    ? fmt(copy.waited.hours, { hours, minutes: String(minutes % 60).padStart(2, "0") })
    : fmt(copy.waited.minutes, { minutes })
}

export function DepositExitModal({
  record,
  reason,
  canSweep: offered,
  sweepable = false,
  stranded,
  onRecovered,
  onClose,
}: {
  record: SipaDeposit
  /** The recovery exit's grounds, or null when only the sweep is on offer. */
  reason: RecoveryReason | null
  /** Whether the sheet opens with the sweep on offer. */
  canSweep: boolean
  /** A sweep could land but for capacity: a recovery sheet offers it once a read clears that. */
  sweepable?: boolean
  /** A token named in Settings, with its balance at the address; the sheet recovers it. */
  stranded?: { token: SipaFundingToken; balance: string }
  /** Called with the recovery's hash once its receipt confirms it; never after a sweep. */
  onRecovered?: (hash: Hex) => void
  onClose: () => void
}) {
  const session = useSession()
  const { config, demo } = session.page
  const { l1TxUrl } = l1Links({ config, demo })
  const depositTokens = useDepositTokens(session)
  const settled = settlementSymbol(depositTokens, record.tokenAddress, record.tokenSymbol)
  const txAmountCap = useRowTxAmountCap(
    session,
    settlementToken(depositTokens, record.tokenAddress),
  )
  const bridgeMode = isDesktopL1SubmitActive()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const { copied, copy: copyLink } = useCopy(session.page)
  const now = useStore(session.page.wallClock)
  // Routes the sweep action; see registrationRecordForSipa for why registration SIPAs differ. The
  // submit reads the records again, and holds while they cannot be read.
  const unread = useStore(session.registrations.view, (view) => view.failed)
  const registration = unread
    ? null
    : registrationRecordForSipa(session.registrations, record.sipaAddress)
  // Unknown while the registrations are unread: the unsweepable line waits rather than advise a
  // top-up at an address a redeploy may have retired.
  const retired = useStore(session.registrations.view, (view) =>
    depositAddressRetired(view, record),
  )

  const [destination, setDestination] = useState("")
  const ceremony = useScreenFlow(session, (latest) => openCeremonyGate(latest))
  const { gate, cancel: cancelGate } = ceremony
  const gateState = useStore(ceremony.state)
  const [nudged, setNudged] = useState(false)
  const {
    state: processingState,
    shown: processing,
    capacityKey,
  } = useSipaProcessing(session, record.sipaAddress)
  // Capacity gates the sweep live; recovery never waits on it.
  const sweepBlocked = !sipaSweepAllowed(processingState)

  const typedValid = isAddress(destination)
  const target = bridgeMode ? (typedValid ? (destination as Address) : null) : l1.account
  // The paid address — the connected account or the typed destination — is screened like the
  // deposit source and withdrawal recipient are.
  const { verdict, cleared, rescreen } = useScreenedAddress(target)
  const ready = !!target && (bridgeMode || !l1.wrongChain) && cleared
  const flow = useScreenFlow(
    {
      ready,
      destination: bridgeMode ? (destination as Address) : undefined,
      from: l1.account ?? undefined,
      stranded: stranded?.token,
      reason,
      sweepable,
      registered: !!registration,
      gate,
      cancelGate,
      onRecovered,
      onClose,
    },
    (latest) =>
      openDepositExitFlow(
        {
          session,
          record,
          action: offered ? "sweep" : "recover",
          exits: depositExits,
          rules: askRules,
          signInDeps: session.page.signInDeps,
        },
        latest,
      ),
  )
  const { phase, action, stage, submitUrl, notice, txHash, refused, refusal, revealed } = useStore(
    flow.state,
  )
  const stalled = useWalletPromptStall(phase === "working" && stage === "signing")
  const canSweep = offered || revealed

  const gross = depositAmounts(
    record,
    settlementDecimals(depositTokens, record.tokenAddress),
  ).grossDisplay
  const amount = stranded
    ? `${stranded.balance} ${stranded.token.symbol}`
    : `${gross} ${record.tokenSymbol}`
  // Held only for the wallet: the exits look disabled but a click says what to do first.
  const needsWallet = !bridgeMode && (!l1.account || l1.wrongChain)
  const heldClass = needsWallet ? "zkm-primary-btn--disabled" : undefined
  const press = (next: ExitAction) => (needsWallet ? setNudged(true) : void flow.run(next))
  const paidLabel = canSweep ? copy.paid.tip : copy.paid.recovered
  // A deposit a sweep can still land on is waiting; an unsweepable one is in a permanent state.
  const waiting = canSweep || reason === "stuck"
  // The notice says no sweep can move it; the stuck copy says one may yet land.
  const permanent =
    processingState?.blocker?.kind === "ceiling" ||
    processingState?.blocker?.kind === "operation-cap"

  // Names the buttons a missing or mis-chained wallet holds disabled.
  const heldExits =
    canSweep && reason
      ? copy.heldExits.both
      : canSweep
      ? copy.heldExits.sweep
      : copy.heldExits.recover

  const title =
    phase === "done"
      ? action === "sweep"
        ? copy.title.onItsWay
        : copy.title.recovered
      : canSweep
      ? copy.title.tooLong
      : stranded
      ? fmt(copy.title.recoverToken, { symbol: stranded.token.symbol })
      : copy.title.recover

  return (
    <Modal variant="bare" label={copy.label} onClose={phase === "working" ? undefined : onClose}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 12,
        }}
      >
        <span className="zkm-type-title-sm" style={{ color: "var(--text-primary)" }}>
          {title}
        </span>
        {phase !== "working" && (
          <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
        )}
      </div>

      {phase === "form" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {refusal && (
            <PasskeyRefusal
              error={refusal}
              onRetry={() => void flow.run(action)}
              testId="deposit-refused"
              retryTestId="deposit-retry"
            />
          )}
          {processing && (
            <DepositProcessingNotice
              sipaAddress={record.sipaAddress}
              state={processing}
              symbol={settled}
              help={(detail) => (
                <PendingLimitsLink
                  sipaAddress={record.sipaAddress}
                  capacityKey={capacityKey}
                  settlementSymbol={settled}
                  detail={detail}
                />
              )}
            />
          )}
          <p
            data-testid="exit-reason"
            style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}
          >
            {canSweep
              ? sweepBlocked
                ? copy.sweepSummary
                : fmt(copy.sweepYourself, {
                    summary: copy.sweepSummary,
                    privacy: copy.selfSweepPrivacy,
                  })
              : reason === "registration-quote"
              ? copy.registrationQuote
              : reason === "unsweepable"
              ? retired !== undefined &&
                unsweepableCopy(record, {
                  amounts: depositAmounts(
                    record,
                    settlementDecimals(depositTokens, record.tokenAddress),
                  ),
                  nativeEth: isNativeEth(record.tokenAddress),
                  txAmountCap,
                  retired,
                })
              : stranded
              ? copy.stranded
              : permanent
              ? copy.unsweepableRecover
              : copy.stuck}
          </p>
          {canSweep && (
            <details className={styles.exitMore} data-testid="sweep-details">
              <summary>{copy.howSweepWorks}</summary>
              <p>
                {fmt(registration ? copy.registrationSweepDetail : copy.sweepDetail, {
                  shared: copy.sweepShared,
                })}
              </p>
            </details>
          )}

          {bridgeMode ? (
            <>
              <TextField
                label={copy.address.label}
                placeholder={copy.address.placeholder}
                autoFocus
                className="ww-autofocus"
                value={destination}
                onChange={setDestination}
                error={destination && !typedValid ? copy.address.invalid : undefined}
              />
              <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                {canSweep ? copy.address.tipNote : copy.address.fundsNote}
              </span>
            </>
          ) : !l1.account ? (
            <>
              <PrimaryGradientButton
                title={l1.connecting ? copy.connecting : copy.connect}
                isLoading={l1.connecting}
                onClick={l1.connect}
              />
              <span
                style={{ color: "var(--text-secondary)", fontSize: 12 }}
                data-testid="exit-needs-wallet"
              >
                {fmt(copy.needsConnect, { exits: heldExits })}
              </span>
            </>
          ) : l1.wrongChain ? (
            <>
              <PrimaryGradientButton
                title={
                  l1.connecting
                    ? copy.switching
                    : fmt(copy.switchTo, { chain: config.l1Chain.name })
                }
                buttonStyle="secondary"
                isLoading={l1.connecting}
                onClick={l1.switchNetwork}
              />
              <span
                style={{ color: "var(--text-secondary)", fontSize: 12 }}
                data-testid="exit-needs-wallet"
              >
                {fmt(copy.needsSwitch, { exits: heldExits, chain: config.l1Chain.name })}
              </span>
            </>
          ) : null}

          {target && !cleared && (
            <ScreeningNotice
              flow="deposit-exit"
              verdict={verdict}
              checkingCopy={copy.screening.checking}
              blockedFallback={copy.screening.blocked}
              errorCopy={bridgeMode ? copy.screening.errorAddress : copy.screening.errorWallet}
              onRetry={rescreen}
            />
          )}

          <div>
            <ConfirmationSheetDetailRow label={copy.rows.amount} value={amount} />
            {waiting && (
              <>
                <ConfirmationSheetDetailRow
                  label={copy.rows.started}
                  value={whenLabel(record.startTime, now)}
                />
                <ConfirmationSheetDetailRow
                  label={copy.rows.waiting}
                  value={waitedLabel(now - record.startTime)}
                />
              </>
            )}
            <ConfirmationSheetDetailRow
              label={copy.rows.address}
              value={shortL1Addr(record.sipaAddress)}
            />
            <ConfirmationSheetDetailRow
              label={paidLabel}
              value={target ? shortL1Addr(target) : "—"}
            />
            <ConfirmationSheetDetailRow
              label={copy.rows.network}
              value={l1ChainFor(config.l1ChainId).name}
            />
          </div>

          {nudged && needsWallet && (
            <p
              role="alert"
              className="ww-sheet__note"
              style={{ textAlign: "center" }}
              data-testid="exit-connect-first"
            >
              {l1.account
                ? fmt(copy.switchFirst, { chain: config.l1Chain.name })
                : copy.connectFirst}
            </p>
          )}
          {refused && (
            <p role="alert" className="ww-sheet__note" data-testid="deposit-sweep-refused">
              {refusedNote(refused, session.page.platform.errors)}
            </p>
          )}
          {canSweep && !refusal && (
            <>
              <PrimaryGradientButton
                title={copy.sweepNow}
                isDisabled={(!ready && !needsWallet) || sweepBlocked}
                className={heldClass}
                onClick={() => press("sweep")}
              />
              {sweepBlocked && (
                <p className={styles.exitHeld} data-testid="sweep-held">
                  {heldDepositLine(processingState)}
                </p>
              )}
              <p className={styles.exitGas} data-testid="sweep-gas">
                {copy.sweepGas}
              </p>
            </>
          )}
          {reason && (
            <>
              {canSweep && (
                <p
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: 13,
                    lineHeight: 1.5,
                    margin: 0,
                  }}
                >
                  {copy.recoverSecondary}
                </p>
              )}
              <PrimaryGradientButton
                title={
                  canSweep
                    ? copy.recoverToAddress
                    : target
                    ? fmt(copy.recoverTo, { address: shortL1Addr(target) })
                    : copy.recover
                }
                buttonStyle={canSweep ? "secondary" : undefined}
                isDisabled={!ready && !needsWallet}
                className={heldClass}
                onClick={() => press("recover")}
              />
            </>
          )}
        </div>
      )}

      {phase === "working" && gateState.kind === "awaiting-action" && (
        <GateStep state={gateState} onCancel={flow.cancelSignIn} />
      )}
      {phase === "working" && gateState.kind !== "awaiting-action" && (
        <div style={{ padding: "24px 0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Spinner size={20} />
            <span style={{ fontSize: 15 }}>
              {stage ? STAGE_LABEL[action][stage] : notice ?? copy.preparing}
            </span>
          </div>
          {stalled && <WalletPromptNote walletName={l1.walletName} onCancel={flow.cancelPrompt} />}
          {stage === "awaiting-browser" && submitUrl && (
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: 13,
                lineHeight: 1.5,
                margin: "12px 0 0 32px",
              }}
            >
              {copy.browser.opened} <span style={{ fontFamily: "monospace" }}>{submitUrl}</span>
              {copy.browser.missing}{" "}
              <span
                role="button"
                onClick={() => copyLink(submitUrl)}
                style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
              >
                {copied ? copy.browser.copied : copy.browser.copy}
              </span>{" "}
              {copy.browser.openThere}
            </p>
          )}
        </div>
      )}

      {phase === "done" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ textAlign: "center", padding: "16px 0 0" }}>
            <DoubleCheckIcon size={40} />
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: 14,
                lineHeight: 1.45,
                margin: "12px 0 0",
              }}
            >
              {action === "sweep"
                ? registration
                  ? fmt(copy.done.registration, { amount })
                  : fmt(copy.done.sweep, { amount })
                : fmt(copy.done.recovered, {
                    amount,
                    target: target ? shortL1Addr(target) : copy.done.yourWallet,
                  })}
            </p>
          </div>
          {txHash && <HashRow label={copy.done.tx} hash={txHash} url={l1TxUrl(txHash)} />}
          <PrimaryGradientButton title={copy.done.action} onClick={onClose} />
        </div>
      )}
    </Modal>
  )
}
