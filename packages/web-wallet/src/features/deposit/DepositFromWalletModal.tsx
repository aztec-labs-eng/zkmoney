import { Modal } from "../../ui/Modal"
import { useEffect, useState, type ReactNode } from "react"
import { formatUnits, parseUnits, type Address, type Hex } from "viem"
import { Network } from "@obsidion/sdk"
import { errorMessage } from "../../errors/catalog"
import {
  depositLimits,
  floorToTypeable,
  WalletError,
  type UsdValuation,
} from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { amountError, decimalInput, parseAmount, shortL1Addr, tokenFigure } from "../../ui/format"
import { TransferWidget } from "../../ui/TransferWidget"
import { MoveReview } from "../../ui/MoveReview"
import { fmt } from "../../lib/fmt"
import copy from "./sendFromWallet.copy"
import { CoinIcon } from "./DepositAddressSheet"
import { WalletCallout } from "./WaitingBlock"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import {
  DesktopBridgeUpdateRequiredError,
  DesktopRecheckTimeoutError,
  DesktopSendOpenError,
  DesktopSendUnresolvedError,
  isDesktopL1SubmitActive,
} from "../../platform/desktopBridge"
import { useCopy } from "../../ui/hooks"
import {
  amountExceedsBalance,
  InsufficientL1BalanceError,
  type L1TokenBalance,
} from "./l1DepositTokenBalance"
import { isWalletRejection, type useL1Wallet } from "../../session/l1Wallet"
import { browserSubmission, holdEnds } from "./fundDeposit"
import {
  depositCreditNote,
  settlementOf,
  useDepositTokens,
  type DepositTokenOption,
} from "../sipa/loadDepositFacts"
import { session } from "../../session/session"
import type { DepositStage } from "./sipaAddresses"
import type { DepositAddress } from "../sipa/depositTarget"
import type { DepositTarget } from "../sipa/depositTarget"
import { useL1TokenBalance } from "./useL1TokenBalance"
import { FundingCapacityPanel } from "./FundingCapacityPanel"
import type { UnknownCapacityPolicy } from "./fundingCapacity"
import { FundingPreflightError, runFundingPreflight } from "./fundingPreflight"
import { useFundingCapacity } from "./useFundingCapacity"
import {
  useWalletPrompt,
  useWalletPromptStall,
  WalletPromptNote,
  WalletPromptOpenError,
  type WalletPromptToken,
} from "./walletPrompt"
import {
  LimitNotice,
  OperationLimits,
  usdFigureGrouped,
  type LimitProblem,
} from "../limits/publicLimit"
import { LimitsInfoButton, WalletAboutLimitsSheet } from "../limits/AboutLimitsSheet"
import { useRowTxAmountCap } from "../token/useTxAmountCap"
import { mockDeposit } from "../../dev/mockDeposit"

const STAGE_LABEL: Partial<Record<DepositStage, string>> = {
  "connecting": "Connecting your wallet",
  "minting": "Minting test tokens",
  "sending": "Approve the transfer in your wallet",
  "awaiting-browser": "Approve the transfer in your browser",
  "confirming": "Waiting for Ethereum confirmation",
  "done": "Done",
}

/** Only capacity known not to take the deposit holds it: an unread bucket or an unknown conversion credit does not. */
const UNKNOWN_CAPACITY: UnknownCapacityPolicy = "proceed"
/** How long a wallet that said it switched chains has to report the new chain. */
const SWITCH_WAIT_MS = 60_000

/** Wallet-side amount: what the user wants to land plus the fee, decimal-safe. */
export function chargedAmount(amount: string, fee: string, decimals: number): string | undefined {
  try {
    return formatUnits(parseUnits(amount.trim(), decimals) + parseUnits(fee, decimals), decimals)
  } catch {
    return undefined
  }
}

/** `chargedAmount` reversed: what lands when the wallet sends `sent`, fee included. */
export function receivedAmount(sent: string, fee: string, decimals: number): string | undefined {
  try {
    const atomic = parseUnits(sent.trim(), decimals) - parseUnits(fee, decimals)
    return formatUnits(atomic > 0n ? atomic : 0n, decimals)
  } catch {
    return undefined
  }
}
/** The approval's hold could not be saved, or another send's hold refused it. */
const isHoldRefusal = (e: unknown): e is WalletError =>
  e instanceof WalletError && (e.code === "deposit.sendHeld" || e.code === "deposit.holdUnsaved")

/**
 * Amount entry → ERC-20 transfer from the connected L1 wallet (or, on the desktop
 * launcher, a helper page in the user's default browser) to the generated deposit address. `onSent`
 * fires as soon as the transfer is broadcast, with what the caller needs to show the deposit's
 * progress before the store has a record for it; `onSendFailed` fires if it then fails to confirm.
 */
export interface SentDeposit {
  address: DepositAddress["address"]
  txHash: Hex
  /** Charged amount, display units of the sent token. */
  amount: string
  tokenSymbol: string
  tokenAddress: Address
  tokenDecimals: number
  walletName?: string
  walletAddress?: Hex
}

/** An amount typed on one sheet, for the next one to start from. */
export interface CarriedAmount {
  amount: string
  side: "from" | "to"
}

export function DepositFromWalletModal({
  l1,
  deposit,
  token,
  fee,
  target,
  minimum: minimumToReceive,
  valuation,
  onClose,
  onSent,
  onSendFailed,
  onSendUnresolved,
  onApproving,
  onNotApproved,
  onFeeChanged,
  onConfirmed,
  payee,
  fixedAmount,
  handle,
  minutes,
  initial,
  onAmount,
  crumb,
  onChangeOrigin,
  onBack,
  onChangeWallet,
}: {
  l1: ReturnType<typeof useL1Wallet>
  deposit: DepositAddress
  /** The picked token; unset `address` means the manifest token. */
  token: DepositTokenOption
  /** Protocol fee in display units; the modal cannot submit until it is known. */
  fee?: string
  /** A target's address, such as a registration's: `fee` is the target's own, fixed, not re-read. */
  target?: DepositTarget["kind"]
  /** The least to receive, in display units, when the address needs more than the usual $1: a
   * target's floor less its fee and what it already holds. */
  minimum?: string
  /** Prices `token` for the published limit; nothing can be sent without it. */
  valuation?: UsdValuation
  onClose: () => void
  onSent: (sent: SentDeposit) => void
  onSendFailed: () => void
  /**
   * The desktop helper was approved to send but no hash arrived: the address may be funded, so it must not be
   * offered again and nothing may say the transfer did not happen.
   */
  onSendUnresolved: () => void
  /**
   * Runs before the desktop helper is approved to send, with the desktop submission id, and, for a payer, before the
   * browser wallet's prompt, with an id for that send. It must resolve once it has durably recorded that a send may
   * follow, or reject so nothing is approved.
   */
  onApproving: (submission: string) => Promise<void>
  /** The submission `onApproving` ran for ended before any approval: nothing was sent under it. */
  onNotApproved: (submission: string) => void
  /** The fee read for a send differed from `fee`; the caller reloads it. */
  onFeeChanged?: () => void
  /** The transfer confirmed on Ethereum. */
  onConfirmed?: () => void
  /** Set when paying someone else's address: names them, and nothing is recorded on this device. */
  payee?: string
  /** What the payee receives, display units: prefilled and fixed. */
  fixedAmount?: string
  /** This wallet's zk.money name, on the side the funds land. */
  handle?: string
  /** How long a deposit takes to reach the private balance, where known. */
  minutes?: number
  /** The amount to start from, typed on another sheet. */
  initial?: CarriedAmount
  onAmount?: (amount: CarriedAmount) => void
  /** A flow's network and coin over the sheet; fixed once the transfer starts. */
  crumb?: (locked: boolean) => ReactNode
  /** Opens the flow's network and coin menu. */
  onChangeOrigin?: () => void
  /** Leaves the form for the step before this sheet. */
  onBack?: () => void
  /** Opens the flow's wallet picker from the From row. */
  onChangeWallet?: () => void
}) {
  // The picked token's row: its cap, its capacity bucket and the token it credits.
  const txAmountCap = useRowTxAmountCap(token.settlesIn)
  const depositTokens = useDepositTokens()
  const config = getConfig()
  const isSandbox = config.network === Network.SANDBOX
  const [amount, setAmount] = useState(
    fixedAmount ?? (initial?.side === "to" ? initial.amount : ""),
  )
  // Dev `/deposit?mock=` starts at the mocked phase.
  const seed = import.meta.env.DEV && !payee ? mockDeposit()?.seed?.fund : undefined
  // `switching` waits on the wallet's chain switch; `switched` carries on into the send.
  const [phase, setPhase] = useState<"form" | "ready" | "switching" | "switched" | "depositing">(
    seed?.phase ?? "form",
  )
  const [stage, setStage] = useState<DepositStage | undefined>(seed?.stage)
  // Wallet balance reported by a rejected transfer; fresher than the mount-time read.
  const [shortfall, setShortfall] = useState<L1TokenBalance>()
  const [submitUrl, setSubmitUrl] = useState<string>()
  const [aboutLimits, setAboutLimits] = useState(false)
  // Why the last send stopped before any transfer, until the amount changes.
  const [preflightNote, setPreflightNote] = useState<string | undefined>(seed?.note)
  const { copied, copy: copyText } = useCopy()
  // Desktop launcher: no wallet extension in its profile, the transfer is approved in the default
  // browser, so there is no connected account to screen or to check a balance against.
  const bridgeMode = isDesktopL1SubmitActive()
  // The account a transfer started from, shown until it ends whatever the wallet switches to.
  const [sendingFrom, setSendingFrom] = useState<Hex | null>()
  const account = phase === "depositing" && sendingFrom !== undefined ? sendingFrom : l1.account
  // Read through the app's own L1 node, so the wallet's current chain does not matter.
  const balance = useL1TokenBalance({ account, token: token.address })
  // A later read supersedes the balance a rejected transfer reported.
  useEffect(() => setShortfall(undefined), [balance])
  const { verdict, cleared, rescreen } = useScreenedAddress(account, "deposit")
  const prompt = useWalletPrompt()
  const stalled = useWalletPromptStall(phase === "depositing" && stage === "sending")
  // Back to the review; the transfer the wallet still holds is handled when it answers.
  const cancelPrompt = () => {
    prompt.cancel()
    setStage(undefined)
    setPhase("ready")
  }

  const parsed = parseAmount(amount)
  // A fixed amount was checked where it was set.
  const minimum = fixedAmount ? 0 : Math.max(1, Number(minimumToReceive ?? 0))
  // The typed amount is what lands; the wallet sends that plus the fee. The published limit counts
  // the send; the protocol ceiling counts the credit, which only the settlement token states up front.
  const limits =
    Number.isFinite(parsed) && fee != null
      ? depositLimits({
          receiveAtomic: parseUnits(amount, token.decimals),
          feeAtomic: parseUnits(fee, token.decimals),
          decimals: token.decimals,
          valuation,
          settlementCreditAtomic: token.swapped ? undefined : parseUnits(amount, token.decimals),
          txAmountCap,
        })
      : undefined
  const problem: LimitProblem | undefined = !valuation
    ? "valuation"
    : limits?.publicLimit === "over"
    ? "public"
    : limits?.protocolCeiling === "over"
    ? "protocol"
    : undefined
  const maximum =
    limits?.maxReceiveAtomic !== undefined
      ? formatUnits(limits.maxReceiveAtomic, token.decimals)
      : undefined
  const valid = Number.isFinite(parsed) && parsed >= minimum && !!limits && !problem
  const charged = valid ? formatUnits(limits.sendAtomic, token.decimals) : undefined
  // ponytail: sandbox always mints from the token's open faucet, so any connected account can deposit.
  const ceiling = shortfall ?? balance
  const overspent =
    !isSandbox && !bridgeMode && !!charged && !!ceiling && amountExceedsBalance(charged, ceiling)
  // The most the wallet can deposit: its balance less the fee, within the published limit.
  const maxToReceive = (() => {
    if (isSandbox || bridgeMode || fixedAmount || !ceiling || fee == null) return undefined
    const feeAtomic = parseUnits(fee, token.decimals)
    const spendable =
      ceiling.raw > feeAtomic ? floorToTypeable(ceiling.raw - feeAtomic, token.decimals) : 0n
    const cap = depositLimits({
      receiveAtomic: 0n,
      feeAtomic,
      decimals: token.decimals,
      valuation,
      settlementCreditAtomic: token.swapped ? undefined : 0n,
      txAmountCap,
    }).maxReceiveAtomic
    const atomic = cap !== undefined && cap < spendable ? cap : spendable
    return atomic > 0n ? formatUnits(atomic, token.decimals) : undefined
  })()
  const gatesPass = !!charged && !overspent && (bridgeMode || (cleared && !l1.wrongChain))

  // Shared capacity meters the portal credit, which equals the entered amount only on the settlement-token route.
  const exactCredit = !token.swapped
  // Capacity is metered in the row's token: the picked one on the exact route.
  const settlement = depositTokens ? settlementOf(depositTokens, token) : token
  const capacitySymbol = exactCredit ? token.symbol : settlement.symbol
  const capacitySource = { kind: "active", token: token.settlesIn } as const
  const capacity = useFundingCapacity({
    rowToken: token.settlesIn,
    amountAtomic:
      Number.isFinite(parsed) && !amountError(amount)
        ? parseUnits(amount, token.decimals)
        : undefined,
    decimals: token.decimals,
    exactCredit,
    mode: "editable",
    symbol: capacitySymbol,
    sentSymbol: token.symbol,
    minimumAtomic: parseUnits(String(minimum), token.decimals),
    unknownCapacity: UNKNOWN_CAPACITY,
  })
  const canSubmit = gatesPass && capacity.view.canFund
  // Everything but the wallet's chain, which the send switches first.
  const canStart =
    !!charged &&
    !overspent &&
    (bridgeMode || cleared) &&
    capacity.view.canFund &&
    (bridgeMode || !!l1.account)
  // A capacity hold is said once, by the capacity line.
  const actionReason = gatesPass && !capacity.view.canFund ? undefined : preflightNote
  // Set when the From field was typed: what lands follows from it.
  const [sentText, setSentText] = useState(
    fixedAmount === undefined && initial?.side === "from" ? initial.amount : undefined,
  )
  const enterAmount = (next: string) => {
    setPreflightNote(undefined)
    setSentText(undefined)
    setAmount(next)
  }
  const enterSent = (next: string) => {
    setPreflightNote(undefined)
    setSentText(next)
  }
  useEffect(() => {
    if (sentText === undefined) return
    setAmount(sentText && fee != null ? receivedAmount(sentText, fee, token.decimals) ?? "" : "")
  }, [sentText, fee, token.decimals])
  useEffect(() => {
    onAmount?.(sentText === undefined ? { amount, side: "to" } : { amount: sentText, side: "from" })
  }, [amount, sentText, onAmount])

  const run = async () => {
    if (!canSubmit) return
    if (prompt.openElsewhere) {
      setPreflightNote(prompt.openElsewhere)
      return
    }
    setPhase("depositing")
    setSendingFrom(l1.account)
    setSubmitUrl(undefined)
    const elapsed = lapTimer()
    // Once the transfer is broadcast the caller owns the UI; this modal is gone.
    let submitted = false
    let approving: string | undefined
    let request: WalletPromptToken | undefined
    const { store, required } = capacity
    try {
      request = prompt.begin()
      await session().fundDeposit({
        target: deposit,
        amountDisplay: charged!,
        from: l1.account ?? undefined,
        walletName: l1.walletName ?? undefined,
        tokenSymbol: token.symbol,
        token: { address: token.address, decimals: token.decimals, settlesIn: token.settlesIn },
        mint: isSandbox && !bridgeMode,
        record: !payee,
        onStage: setStage,
        onBrowserSubmit: setSubmitUrl,
        beforeApprove: (submission) => {
          approving = submission
          return onApproving(submission)
        },
        // A payer's hold is saved before the wallet prompt: the page may close before the hash.
        beforeSend: payee
          ? () => {
              approving = browserSubmission()
              return onApproving(approving)
            }
          : undefined,
        preflight: (fresh) =>
          runFundingPreflight({
            store,
            required,
            unknownCapacity: UNKNOWN_CAPACITY,
            shownFee: fee,
            freshFee: target ? fee : fresh.feeDisplay,
          }),
        onSubmitted: (txHash) => {
          submitted = true
          prompt.settle(request)
          onSent({
            address: deposit.address,
            txHash,
            amount: charged!,
            tokenSymbol: token.symbol,
            tokenAddress: token.address,
            tokenDecimals: token.decimals,
            walletName: l1.walletName ?? undefined,
            walletAddress: l1.account ?? undefined,
          })
        },
      })
      onConfirmed?.()
      fireEvent("deposit_funded", {
        duration_ms: elapsed(),
        funding: "wallet",
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
        ...(target === "registration" && { registration: true }),
      })
    } catch (e) {
      if (e instanceof WalletPromptOpenError) {
        setPreflightNote(e.message)
        setPhase("ready")
        return
      }
      if (approving && !submitted && holdEnds(approving, e)) onNotApproved(approving)
      if (!submitted && (prompt.cancelled(request) || isWalletRejection(e))) {
        setPhase("ready")
        return
      }
      fireEvent("action_failed", { action: "deposit:send", code: failureCode(e) })
      if (submitted) {
        onSendFailed()
        showReportableError(e, "deposit:confirm")
        return
      }
      if (e instanceof InsufficientL1BalanceError) {
        setShortfall(e.balance)
        setPhase("form")
        return
      }
      // Stopped before any transfer: the form shows why.
      if (isHoldRefusal(e)) {
        setPreflightNote(errorMessage(e))
        setPhase("form")
        return
      }
      // Stopped before any transfer: the form shows the new capacity and fee.
      if (
        e instanceof FundingPreflightError ||
        e instanceof DesktopRecheckTimeoutError ||
        e instanceof DesktopBridgeUpdateRequiredError ||
        e instanceof DesktopSendOpenError
      ) {
        if (e instanceof FundingPreflightError && e.reason === "quote-changed") onFeeChanged?.()
        setPreflightNote(e.message)
        setPhase("form")
        return
      }
      if (e instanceof DesktopSendUnresolvedError) {
        onSendUnresolved()
        return
      }
      setPhase("ready")
      showReportableError(e, "deposit:send")
    } finally {
      prompt.settle(request)
    }
  }

  const start = async () => {
    if (bridgeMode || !l1.wrongChain) return void run()
    setPreflightNote(undefined)
    setPhase("switching")
    setPhase((await l1.switchNetwork()) ? "switched" : "ready")
  }
  // The switch lands on a later render; the send goes on from there. A wallet that said it switched
  // but stays on another chain sends the user back to the review.
  useEffect(() => {
    if (phase !== "switched") return
    if (!l1.wrongChain) {
      setPhase("ready")
      void run()
      return
    }
    const timer = setTimeout(() => {
      setPhase("ready")
      setPreflightNote(fmt(copy.progress.switchFailed, { network }))
    }, SWITCH_WAIT_MS)
    return () => clearTimeout(timer)
  }, [phase, l1.wrongChain])

  // No dismissing mid-transfer: the address is single-use and a second sheet could fund it twice.
  const dismiss = () => {
    if (phase !== "depositing") onClose()
  }
  // Back on every step but the transfer itself.
  const back = phase === "form" ? onBack : phase === "ready" ? () => setPhase("form") : undefined
  const busy = phase === "switching" || phase === "switched" || phase === "depositing"
  const network = isSandbox ? "the sandbox network" : config.l1Chain.name

  const from = bridgeMode
    ? copy.browserWallet
    : account
    ? fmt(copy.from, {
        wallet: l1.walletName ?? copy.walletFallback,
        address: shortL1Addr(account),
      })
    : copy.noWallet
  // A wallet that left mid-sheet: connect one here and carry on.
  const fromPick = bridgeMode
    ? undefined
    : account
    ? onChangeWallet && { testId: "fund-change-wallet", onPick: onChangeWallet }
    : { testId: "fund-connect-wallet", onPick: () => void l1.connect() }
  // What leaves the wallet: the typed amount plus the fee.
  const sends = fee != null && amount ? chargedAmount(amount, fee, token.decimals) : undefined
  const typedError = amountError(sentText ?? amount)
  const swapped = capacitySymbol !== token.symbol
  const button = (
    <PrimaryGradientButton
      title={phase === "form" ? copy.review : fmt(copy.send, { coin: token.symbol })}
      isLoading={busy}
      isDisabled={!canStart}
      onClick={() => (phase === "form" ? setPhase("ready") : void start())}
      style={{ width: "100%", height: 48 }}
    />
  )

  const browserNote = stage === "awaiting-browser" && submitUrl && (
    <p className="ww-deposit__note">
      A page opened in your regular browser at <code>{submitUrl}</code> —{" "}
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        onClick={() => copyText(submitUrl)}
      >
        {copied ? "copied" : "copy link"}
      </button>{" "}
      and open it there yourself if nothing appeared.
    </p>
  )
  const toName = payee ? `@${payee}` : handle ? fmt(copy.to, { handle }) : copy.toFallback

  const formView = (
    <>
      <div className="ww-deposit-sheet__head ww-deposit-sheet__head--tight">
        <GradientText size={24} weight={700}>
          {payee ? `Pay @${payee}` : copy.title}
        </GradientText>
        <p className="ww-deposit-sheet__sub--sm">{from}</p>
      </div>
      <div className="ww-fund__fields">
        <TransferWidget
          from={{
            label: "From",
            who: !bridgeMode && !account ? copy.connect : from,
            onPickWho: fromPick?.onPick,
            whoTestId: fromPick?.testId,
            amount: (
              <input
                aria-label="Amount to send"
                readOnly={!!fixedAmount}
                inputMode="decimal"
                placeholder="0"
                value={sentText ?? sends ?? ""}
                onChange={(e) => enterSent(decimalInput(e.target.value))}
              />
            ),
            note: ceiling && (
              <>
                {fmt(copy.balance, {
                  amount: usdFigureGrouped(
                    formatUnits(floorToTypeable(ceiling.raw, ceiling.decimals), ceiling.decimals),
                  ),
                })}
                {maxToReceive && (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-pay__max"
                    onClick={() => enterAmount(maxToReceive)}
                  >
                    MAX
                  </button>
                )}
              </>
            ),
            asset: {
              icon: <CoinIcon token={token} size={32} />,
              symbol: token.symbol,
              chain: config.l1Chain.name,
              onPick: onChangeOrigin,
            },
          }}
          to={{
            label: "To",
            who: toName,
            approx: true,
            amount: (
              <input
                aria-label="Amount to receive"
                readOnly={!!fixedAmount}
                inputMode="decimal"
                placeholder="0"
                value={amount}
                onChange={(e) => enterAmount(decimalInput(e.target.value))}
              />
            ),
            note: fee != null && (
              <span data-testid="fund-fee">
                {fmt(copy.fee, { fee: tokenFigure(fee, capacitySymbol) })}
              </span>
            ),
            asset: {
              icon: <CoinIcon token={settlement} size={32} />,
              symbol: capacitySymbol,
              chain: config.l1Chain.name,
            },
          }}
        />
        {(overspent || typedError) && (
          <span className="ww-pay__error">
            {overspent ? "Not enough funds in your wallet" : typedError}
          </span>
        )}
        <OperationLimits
          operation="deposit"
          minimum={usdFigureGrouped(String(minimum))}
          info={
            <LimitsInfoButton
              topic="limit"
              label="About the deposit limit"
              capacity={capacitySource}
              settlementSymbol={capacitySymbol}
            />
          }
        />
        {problem && (problem === "valuation" || amount) && (
          <LimitNotice
            operation="deposit"
            problem={problem}
            maximum={problem === "public" && maximum ? usdFigureGrouped(maximum) : undefined}
            onUseMaximum={maximum && !fixedAmount ? () => enterAmount(maximum) : undefined}
          />
        )}
        <FundingCapacityPanel
          view={capacity.view}
          onRetry={capacity.retry}
          onUseAvailable={fixedAmount ? undefined : enterAmount}
          onAboutLimits={() => setAboutLimits(true)}
        />
        <p className="ww-limits__note" data-testid="fund-credit-note">
          {depositCreditNote(token, settlement)}
        </p>
        {account && !cleared && (
          <ScreeningNotice
            verdict={verdict}
            checkingCopy="Checking your wallet…"
            blockedFallback="This wallet can't be used to deposit. Connect a different one."
            errorCopy="Couldn't verify your wallet. Check your internet connection or try another wallet."
            onRetry={rescreen}
          />
        )}
      </div>
    </>
  )

  const progressView = (
    <>
      <div className="ww-deposit-sheet__head ww-deposit-sheet__head--tight">
        <CoinIcon token={token} />
        <GradientText size={24} weight={700}>
          {payee ? `Pay @${payee}` : copy.title}
        </GradientText>
        <p className="ww-deposit-sheet__sub--sm">{from}</p>
      </div>
      <MoveReview
        to={toName}
        toDetail={!payee && handle ? copy.toFallback : undefined}
        token={
          <>
            <img src={token.icon} alt="" width={16} height={16} />
            {swapped
              ? fmt(copy.progress.pair, { from: token.symbol, to: capacitySymbol })
              : token.symbol}
          </>
        }
        send={
          swapped
            ? fmt(copy.progress.send, {
                amount: tokenFigure(amount, token.symbol),
                lands: tokenFigure(amount, capacitySymbol),
              })
            : tokenFigure(amount, token.symbol)
        }
        feeLabel={copy.progress.fee}
        fee={fee != null ? tokenFigure(fee, capacitySymbol) : "--"}
        total={tokenFigure(charged ?? sends ?? "0", token.symbol)}
        network={
          <>
            {config.l1Chain.name}
            {minutes !== undefined && <small>{fmt(copy.progress.arrives, { minutes })}</small>}
          </>
        }
      />
      {phase === "depositing" && (
        <WalletCallout text={STAGE_LABEL[stage ?? "connecting"] ?? "Working…"} />
      )}
      {(phase === "switching" || phase === "switched") && (
        <WalletCallout text={fmt(copy.progress.switchChain, { network })} />
      )}
      {browserNote}
    </>
  )

  return (
    <Modal
      variant="bare"
      label={copy.title}
      className="ww-deposit-warning ww-deposit-sheet ww-bridge-sheet"
      onClose={phase === "depositing" ? undefined : onClose}
    >
      {back && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={back} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={dismiss} />
      </div>
      {crumb?.(phase !== "form")}
      {phase === "form" ? formView : progressView}
      {actionReason && !busy && (
        <p className="ww-capacity__reason" data-testid="funding-action-reason">
          {actionReason}
        </p>
      )}
      {button}
      {stalled && <WalletPromptNote walletName={l1.walletName} onCancel={cancelPrompt} />}
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic="capacity"
          capacity={capacitySource}
          settlementSymbol={capacitySymbol}
          onClose={() => setAboutLimits(false)}
        />
      )}
    </Modal>
  )
}
