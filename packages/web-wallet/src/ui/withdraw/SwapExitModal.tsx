/**
 * The exits from a withdrawal or a Savings move no relayer has finished, behind one surface, the
 * deposit exit's twin. A late burn on the `MultiStepExecutor` is released yourself, which runs its
 * route, or recovered through the executor's `recover`; the sheet simulates a withdrawal's release
 * first, and offers recovery alone when it reverts. A bridge's refund, back in an escrow, is
 * recovered alone.
 *
 * In a browser the connected wallet pays the gas; in the desktop launcher the transaction is
 * approved on a helper page in the user's default browser. The recovery's destination is typed. It
 * starts as the withdrawal's own recipient, or as the connected wallet for a bridge-out, whose
 * recipient is on another chain.
 */
import type { Pace } from "@obsidion/core/cadence"
import { SheetHeader } from "../parts/SheetHeader/SheetHeader"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { useState } from "react"
import exitCopy from "@obsidion/wallet-features/withdraw/SwapExitModal/SwapExitModal.copy"
import { isAddress, type Address, type Hex } from "viem"
import {
  ACROSS_INPUT_DECIMALS,
  canRecoverRefund,
  refundEscrow,
  savingsMoveDestination,
  WalletError,
  type MoveRecord,
  type WithdrawalRecord,
  waitingSince,
  withdrawalOutput,
  type L1ExitStage,
  withdrawKind,
  lapTimer,
  NO_SERVICE,
  offersReleaseTip,
  serviceStatus,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { truncateMiddle } from "@obsidion/wallet-features/truncateMiddle"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  PrimaryGradientButton,
  Spinner,
  TextField,
} from "@obsidion/web-ds"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { shortL1Addr } from "../parts/format"
import { AddressLink } from "../parts/AddressLink/AddressLink"
import { Modal } from "../parts/Modal"
import { useAnalytics } from "../../lib/analytics"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { HashRow, l1Links, whenLabel } from "../parts/detailRows"
import { useCopy } from "../parts/hooks"
import { ScreeningNotice, useScreenedAddress } from "../parts/screening"
import { waitedLabel } from "../deposit/DepositExitModal/DepositExitModal"
import { isWalletRejection } from "../../session/l1Wallet"
import { useL1Wallet } from "../../session/useL1Wallet"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { useWalletPrompt, useWalletPromptStall } from "../../session/walletPrompt"
import { WalletPromptNote } from "../deposit/WalletPromptNote/WalletPromptNote"
import { ExitWalletRow } from "./ExitWalletRow"
import {
  recoverExecutorWithdrawal,
  recoverRefund,
  type MoveSendWatch,
  type SwapExitOptions,
} from "@obsidion/wallet-features/flows/withdraw/swapRecovery"
import {
  finalizeWalletFor,
  selfFinalize,
} from "@obsidion/wallet-features/flows/withdraw/selfFinalize"
import { useExecutorRelease } from "@obsidion/wallet-features/flows/withdraw/useExecutorRelease"
import type { HoldingPrice } from "@obsidion/front-core"
import {
  bridgeRefundCopy,
  payoutTokens,
  unswappableCopy,
} from "@obsidion/wallet-features/withdraw/unswappableCopy"
import { coinFigure } from "@obsidion/wallet-features/format"
import { moveRecoveryPays } from "@obsidion/wallet-features/flows/withdraw/moveRecoveryPays"
import { fmt, fmtNodes } from "../../lib/fmt"
import type { WalletPromptToken } from "@obsidion/front-core"
import promptCopy from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"

/** Which exit the user is running. */
type ExitAction = "execute" | "recover"

const stageLabel = (run: string): Record<ExitAction, Record<L1ExitStage, string>> => ({
  execute: {
    "signing": fmt(exitCopy.stages.execute.signing, { run }),
    "awaiting-browser": fmt(exitCopy.stages.execute.awaitingBrowser, { run }),
    "confirming": exitCopy.stages.confirming,
  },
  recover: {
    "signing": exitCopy.stages.recover.signing,
    "awaiting-browser": exitCopy.stages.recover.awaitingBrowser,
    "confirming": exitCopy.stages.confirming,
  },
})

export function SwapExitModal({
  record,
  linkFragment,
  move,
  pace,
  onClose,
}: {
  /** A paylink visitor's cash-out: the link's recovery key signs the recovery. */
  linkFragment?: string
  /** The page's: the L1 receipt wait polls at its interval. */
  pace: Pick<Pace, "foreignMs">
  onClose: () => void
} & (
  | {
      /** A withdrawal on the `MultiStepExecutor`. */
      record: WithdrawalRecord
      move?: undefined
    }
  | {
      /** The move's burn, when this device made it. */
      record?: WithdrawalRecord
      /**
       * A stalled Savings move: its release goes on to the move's destination; recovery sends what
       * its burn released back to L1. `price`: the moved holding's, once read.
       */
      move: { record: MoveRecord; price?: HoldingPrice }
    }
)) {
  const analytics = useAnalytics()
  const session = useSession()
  const { config, demo } = session.page
  const { l1TxUrl, l1AddressUrl, recipientUrl } = l1Links({ config, demo })
  const bridgeMode = isDesktopL1SubmitActive()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const { copied, copy } = useCopy(session.page)
  const swap = move ? undefined : record
  const moved = move?.record
  // Once its bridge refunds an escrow, no release is left: the escrow is recovered.
  const refund = swap?.bridgeOut?.refunded ? swap : undefined
  // The route runs in the release, which the user may send while it simulates.
  const release = useExecutorRelease(session, refund ? undefined : swap)
  // A relayer or another device ended the withdrawal while the sheet was open: no exit is left.
  const gone = release === "gone"
  const bridgedOut = swap?.bridgeOut
  const releaseRun =
    swap && !offersReleaseTip(swap)
      ? exitCopy.untippedReleaseRun
      : bridgeMode
      ? exitCopy.desktopReleaseRun
      : exitCopy.releaseRun
  // A move with no quote on this device names a tip only where its burn's record does.
  const moveTipped = (moved?.quote?.relayerTip ?? 0n) > 0n || (!!record && offersReleaseTip(record))
  const moveRelease = !moveTipped
    ? exitCopy.untippedMoveRelease
    : bridgeMode
    ? exitCopy.desktopMoveRelease
    : exitCopy.moveRelease
  const runCopy = bridgedOut
    ? fmt(releaseRun.bridge, { output: String(swap?.swapOutput), chain: bridgedOut.chainName })
    : swap?.stablecoinPayout
    ? fmt(releaseRun.payout, { output: payoutTokens(swap) })
    : releaseRun.swap
  const canExecute = !!move || (!refund && release !== "reverts" && !gone)
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const signerBuilt = useStore(session.teeSigner, serviceStatus) === "ready"
  // A move's burn pays the executor, so there is no recipient of its own to recover to.
  const moveTo =
    moved && savingsMoveDestination(moved) === "savings" ? exitCopy.savings : exitCopy.mainAccount
  const pays = moved && moveRecoveryPays(moved, move?.price)
  const escrowAddress = refund && refundEscrow(refund)?.escrow
  const recipientLink = swap && (
    <AddressLink
      address={swap.recipient}
      label={swap.recipientAlias ?? truncateMiddle(swap.recipient, 12)}
      url={recipientUrl(swap)}
    />
  )
  const held = pays?.symbol ?? refund?.swapOutput ?? "DAI"

  // A bridge-out's recipient was chosen for another chain, and a link cash-out's may be an exchange
  // address that credits no DAI, so both start at the connected wallet, an Ethereum address the user
  // holds. Until the user types, it follows that wallet as it connects.
  const [typed, setDestination] = useState<string>()
  const ownWallet = !!swap?.bridgeOut || !!linkFragment
  const destination = typed ?? (ownWallet ? l1.account : swap?.recipient) ?? ""
  const [phase, setPhase] = useState<"form" | "working" | "done">("form")
  const [action, setAction] = useState<ExitAction>(canExecute ? "execute" : "recover")
  const [stage, setStage] = useState<L1ExitStage>()
  const [submitUrl, setSubmitUrl] = useState<string>()
  const [txHash, setTxHash] = useState<Hex>()
  const [recoveredAmount, setRecoveredAmount] = useState<string>()
  const [refused, setRefused] = useState<string>()
  const prompt = useWalletPrompt()
  const stalled = useWalletPromptStall(phase === "working" && stage === "signing")
  // Back to the form; the transaction the wallet still holds is handled when it answers.
  const cancelPrompt = () => {
    prompt.cancel()
    setStage(undefined)
    setPhase("form")
  }

  const typedValid = isAddress(destination)
  const target = typedValid ? (destination as Address) : null
  // The recovered-to address is screened like the recipient was at withdraw time.
  const { verdict, cleared, rescreen } = useScreenedAddress(target)
  const amount = swap
    ? `${swap.amount} ${displayTokenSymbol(swap.tokenSymbol)}`
    : pays?.amount ?? exitCopy.moveFunds
  const connected = bridgeMode || (!!l1.account && !l1.wrongChain)
  const readyToExecute = connected && release !== "checking"
  const readyToRecover = connected && !!target && cleared
  const startedAt = record?.startTime ?? moved?.startTime ?? 0
  const enteredAt = record ? waitingSince(record) : startedAt
  const now = useStore(session.page.wallClock)

  /**
   * The move's run or recovery, with the account's keys; each opens its own L1 channel, which
   * reports to `watch`.
   */
  const exitMove = async (
    record: MoveRecord,
    next: ExitAction,
    to: Address | null,
    watch: MoveSendWatch,
  ) => {
    const moves = await session.moveCommands?.ready()
    if (!moves) throw new WalletError("account.locked", "moves need a signed-in account")
    if (next === "execute") return moves.run(record.id, watch)
    if (!to) throw new WalletError("invariant", "a recovery needs an address")
    return moves.recover(record.id, to, watch)
  }

  /** The executor's release, sent from the connected wallet: it runs the route, as a relayer's would. */
  const sendRelease = async (
    record: WithdrawalRecord,
    opts: Parameters<typeof selfFinalize>[2],
  ) => {
    const ready = { wallet: walletBuilt, account: unlocked, signer: signerBuilt }
    return await selfFinalize(record, await finalizeWalletFor(session, record, ready), opts)
  }

  const send = async (next: ExitAction, opts: Omit<SwapExitOptions, "session">) => {
    if (refund) {
      const recovered = await recoverRefund(refund, { ...opts, session })
      setRecoveredAmount(coinFigure(recovered.amount, ACROSS_INPUT_DECIMALS, held))
      return recovered.txHash
    }
    if (swap)
      return next === "recover"
        ? recoverExecutorWithdrawal(swap, { ...opts, session })
        : sendRelease(swap, { ...opts, session })
    if (!moved) throw new WalletError("invariant", "an exit needs a withdrawal or a move")
    return exitMove(moved, next, target, { ...opts, burn: record })
  }

  const submit = async (next: ExitAction) => {
    if (prompt.openElsewhere) {
      setRefused(promptCopy.walletPromptOpen)
      return
    }
    const finalizes = !!swap && next === "execute"
    setAction(next)
    setRefused(undefined)
    setPhase("working")
    setStage(undefined)
    setSubmitUrl(undefined)
    const elapsed = lapTimer(session.page.now)
    let request: WalletPromptToken | undefined
    const opts = {
      destination: target ?? undefined,
      from: l1.account ?? undefined,
      linkFragment,
      onHelperOpened: setSubmitUrl,
      pace,
      // Confirming means the wallet answered; the slot frees before the receipt lands.
      onStage: (next: L1ExitStage) => {
        setStage(next)
        if (next === "confirming") prompt.settle(request)
      },
    }
    try {
      request = prompt.begin()
      const hash = await send(next, opts)
      setTxHash(hash)
      setPhase("done")
      const kind = swap ? withdrawKind(swap) : "savings"
      // Reason and timing only — the addresses are as identifying as the withdrawal itself. An
      // executor release is the portal's `withdraw`, so it counts as a self-finalize.
      if (finalizes)
        analytics.fireEvent("withdrawal_self_finalized", { duration_ms: elapsed(), kind })
      else
        analytics.fireEvent(
          next === "execute" ? "withdrawal_swap_executed" : "withdrawal_swap_recovered",
          { duration_ms: elapsed(), reason: "stuck", kind },
        )
    } catch (e) {
      setPhase("form")
      if (e instanceof WalletError && e.code === "wallet.promptOpen") {
        setRefused(promptCopy.walletPromptOpen)
        return
      }
      if (prompt.cancelled(request) || isPasskeyCancelled(e) || isWalletRejection(e)) return
      const scope = finalizes
        ? "withdrawal:self-finalize"
        : next === "execute"
        ? "withdrawal:swap-execute"
        : "withdrawal:swap-recover"
      actionFailed(analytics.fireEvent, scope, e)
      session.page.platform.errors.report(
        e,
        finalizes
          ? "withdrawal:finalize"
          : next === "execute"
          ? "withdrawal:swap"
          : "withdrawal:recovery",
        {
          title:
            next === "execute"
              ? move
                ? exitCopy.failed.move
                : exitCopy.failed.release
              : exitCopy.failed.recovery,
        },
      )
    } finally {
      prompt.settle(request)
    }
  }

  const title = move
    ? phase === "done"
      ? action === "execute"
        ? exitCopy.moveSent
        : exitCopy.title.moveRecovered
      : exitCopy.title.moveStuck
    : phase === "done"
    ? action === "execute"
      ? exitCopy.title.withdrawalReleased
      : exitCopy.title.withdrawalRecovered
    : gone
    ? exitCopy.title.withdrawalUpdated
    : canExecute
    ? exitCopy.title.withdrawalStuck
    : exitCopy.title.recover

  return (
    <Modal variant="bare" label={title} onClose={phase === "working" ? undefined : onClose}>
      <>
        <SheetHeader
          title={title}
          onClose={phase === "working" ? undefined : onClose}
          closeLabel={exitCopy.close}
        />

        {phase === "form" && gone && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
              {exitCopy.releaseGone}
            </p>
            <PrimaryGradientButton title={exitCopy.done} onClick={onClose} />
          </div>
        )}

        {phase === "form" && !gone && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
              {move
                ? fmt(moveRelease, { to: moveTo })
                : release === "checking"
                ? exitCopy.preparing
                : refund
                ? bridgeRefundCopy(refund, canRecoverRefund(refund))
                : swap && (canExecute ? runCopy : unswappableCopy(swap))}
            </p>
            {canExecute && release === "unknown" && (
              <p className="ww-sheet__note" data-testid="swap-exit-release-unchecked">
                {exitCopy.releaseUnchecked}
              </p>
            )}

            {!bridgeMode && <ExitWalletRow l1={l1} chainName={config.l1Chain.name} />}
            {refused && (
              <p role="alert" className="ww-sheet__note" data-testid="swap-exit-refused">
                {refused}
              </p>
            )}

            <div>
              <ConfirmationSheetDetailRow label={exitCopy.amount} value={amount} />
              <ConfirmationSheetDetailRow
                label={exitCopy.started}
                value={whenLabel(startedAt, now)}
              />
              <ConfirmationSheetDetailRow
                label={exitCopy.waiting}
                value={waitedLabel(now - enteredAt)}
              />
              {swap ? (
                <ConfirmationSheetDetailRow
                  label={exitCopy.recipient}
                  value={fmtNodes(exitCopy.recipientValue, {
                    output: String(withdrawalOutput(swap)),
                    recipient: recipientLink,
                  })}
                />
              ) : (
                <ConfirmationSheetDetailRow label={exitCopy.to} value={moveTo} />
              )}
              {escrowAddress && (
                <ConfirmationSheetDetailRow
                  label={exitCopy.escrow}
                  value={<AddressLink address={escrowAddress} url={l1AddressUrl(escrowAddress)} />}
                />
              )}
              <ConfirmationSheetDetailRow
                label={exitCopy.network}
                value={l1ChainFor(config.l1ChainId).name}
              />
            </div>

            {canExecute && (
              <PrimaryGradientButton
                title={move ? exitCopy.releaseMove : exitCopy.runRelease}
                isDisabled={!readyToExecute}
                onClick={() => void submit("execute")}
              />
            )}

            {canExecute && (
              <p
                style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}
              >
                {move
                  ? fmt(exitCopy.moveRecoverInstead, { symbol: held })
                  : exitCopy.releaseRecoverInstead}
              </p>
            )}
            <TextField
              label={fmt(exitCopy.recoverLabel, { symbol: held })}
              placeholder={exitCopy.addressPlaceholder}
              value={destination}
              onChange={setDestination}
              error={destination && !typedValid ? exitCopy.invalidAddress : undefined}
            />
            <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
              {fmt(exitCopy.recoverWarning, { symbol: held })}
            </span>
            {target && !cleared && (
              <ScreeningNotice
                flow="withdraw"
                verdict={verdict}
                checkingCopy={exitCopy.checkingAddress}
                blockedFallback={exitCopy.addressBlocked}
                errorCopy={exitCopy.addressUnverified}
                onRetry={rescreen}
              />
            )}
            <PrimaryGradientButton
              title={
                target
                  ? fmt(exitCopy.recoverTo, { symbol: held, address: shortL1Addr(target) })
                  : fmt(exitCopy.recover, { symbol: held })
              }
              buttonStyle={canExecute ? "secondary" : undefined}
              isDisabled={!readyToRecover}
              onClick={() => void submit("recover")}
            />
          </div>
        )}

        {phase === "working" && (
          <div style={{ padding: "24px 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Spinner size={20} />
              <span style={{ fontSize: 15 }}>
                {stage
                  ? stageLabel(move ? exitCopy.run.move : exitCopy.run.release)[action][stage]
                  : exitCopy.preparing}
              </span>
            </div>
            {stalled && <WalletPromptNote walletName={l1.walletName} onCancel={cancelPrompt} />}
            {stage === "awaiting-browser" && submitUrl && (
              <p
                style={{
                  color: "var(--text-secondary)",
                  fontSize: 13,
                  lineHeight: 1.5,
                  margin: "12px 0 0 32px",
                }}
              >
                {fmtNodes(exitCopy.browserOpened, {
                  url: <span style={{ fontFamily: "monospace" }}>{submitUrl}</span>,
                  link: (
                    <span
                      role="button"
                      onClick={() => copy(submitUrl)}
                      style={{ color: "var(--accent-green, #6c9)", cursor: "pointer" }}
                    >
                      {copied ? exitCopy.copied : exitCopy.copyLink}
                    </span>
                  ),
                })}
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
                {action === "execute" && bridgedOut
                  ? fmtNodes(exitCopy.bridged, {
                      output: String(swap!.swapOutput),
                      recipient: recipientLink,
                      chain: bridgedOut.chainName,
                    })
                  : action === "execute" && swap
                  ? fmtNodes(exitCopy.swapped, {
                      output: payoutTokens(swap),
                      recipient: recipientLink,
                    })
                  : action === "execute"
                  ? fmt(exitCopy.moveSentTo, { to: moveTo })
                  : fmtNodes(exitCopy.recovered, {
                      amount: recoveredAmount ?? amount,
                      address: target ? (
                        <AddressLink address={target} url={l1AddressUrl(target)} />
                      ) : (
                        exitCopy.chosenAddress
                      ),
                    })}
              </p>
            </div>
            {txHash && <HashRow label={exitCopy.l1Tx} hash={txHash} url={l1TxUrl(txHash)} />}
            <PrimaryGradientButton title={exitCopy.done} onClick={onClose} />
          </div>
        )}
      </>
    </Modal>
  )
}
