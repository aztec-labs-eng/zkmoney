import { Modal } from "../../../ui/Modal"
import { Warning } from "../../../ui/Warning"
import { useState } from "react"
import { formatUnits, parseUnits, type Address, type Hex } from "viem"
import { Network } from "@obsidion/sdk"
import { errorMessage } from "../../../errors/catalog"
import { depositLimits, isHoldRefusal, type UsdValuation } from "@obsidion/front-core"
import type { Store } from "@obsidion/front-core"
import { CornerButton } from "../../../ui/flow/CornerButton/CornerButton"
import { showReportableError } from "../../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../../lib/analytics"
import { amountError, floorTo, shortL1Addr, tokenFigure, usdFigure } from "../../../ui/format"
import { coinFigure, displayDecimals } from "../../../ui/coinDecimals"
import { fmt } from "../../../lib/fmt"
import copy from "../sendFromWallet.copy"
import { CoinIcon } from "../DepositAddressSheet/DepositAddressSheet"
import { AmountStep } from "../../../ui/flow/AmountStep/AmountStep"
import amountCopy from "../../../ui/flow/AmountStep/AmountStep.copy"
import { DepositReview } from "../DepositReview/DepositReview"
import reviewCopy from "../DepositReview/DepositReview.copy"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import {
  DesktopBridgeUpdateRequiredError,
  DesktopRecheckTimeoutError,
  DesktopSendOpenError,
  DesktopSendUnresolvedError,
  isDesktopL1SubmitActive,
} from "../../../platform/desktopBridge"
import { useCopy } from "../../../ui/hooks"
import {
  amountExceedsBalance,
  InsufficientL1BalanceError,
  type L1TokenBalance,
} from "../l1DepositTokenBalance"
import { isWalletRejection, type useL1Wallet } from "../../../session/l1Wallet"
import { browserSubmission, holdEnds } from "../fundDeposit"
import {
  settlementOf,
  useDepositTokens,
  type DepositTokenOption,
} from "../../sipa/loadDepositFacts"
import { useSession } from "../../../session/session"
import type { DepositStage } from "../sipaAddresses"
import type { DepositAddress } from "../../sipa/depositTarget"
import type { DepositTarget } from "../../sipa/depositTarget"
import { useL1TokenBalance } from "../useL1TokenBalance"
import { FundingCapacityPanel } from "../FundingCapacityPanel"
import type { UnknownCapacityPolicy } from "../fundingCapacity"
import { FundingPreflightError, runFundingPreflight } from "../fundingPreflight"
import { useFundingCapacity } from "../useFundingCapacity"
import {
  useWalletPrompt,
  useWalletPromptStall,
  WalletPromptOpenError,
} from "../../../session/walletPrompt"
import type { WalletPromptToken } from "../../../session/walletPrompt"
import { WalletPromptNote } from "../WalletPromptNote/WalletPromptNote"
import { LimitNotice, usdFigureGrouped, type LimitProblem } from "../../limits/publicLimit"
import { WalletAboutLimitsSheet } from "../../limits/AboutLimitsSheet"
import { useRowTxAmountCap } from "../../token/useTxAmountCap"
import { mockDeposit } from "../../../dev/mockDeposit"
import { useOpened, useScreenFlow } from "../../../ui/useScreenFlow"
import { openChainSwitch } from "./chainSwitchFlow"

const STAGE_LABEL: Partial<Record<DepositStage, string>> = {
  "minting": "Minting test tokens",
  "sending": reviewCopy.approve,
  "awaiting-browser": "Approve the transfer in your browser",
  "confirming": "Waiting for Ethereum confirmation",
  "done": "Done",
}

/** Only capacity known not to take the deposit holds it: an unread bucket or an unknown conversion credit does not. */
const UNKNOWN_CAPACITY: UnknownCapacityPolicy = "proceed"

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

/**
 * Amount entry → ERC-20 transfer from the connected L1 wallet (or, on the desktop
 * launcher, a helper page in the user's default browser) to the generated deposit address. `onSent`
 * fires as soon as the transfer is broadcast, with what the caller needs to show the deposit's
 * progress before discovery fills its record; `onSendFailed` fires if it then fails to confirm.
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

/** The amount the deposit sheets share: each opens on it and keeps it at what it holds. */
export type AmountCarry = Store<CarriedAmount | undefined>

/** Sets `carry` to `now` where it differs. Nothing subscribes to it, so a render may write it. */
export function keepCarried(carry: AmountCarry | undefined, now: CarriedAmount): void {
  const held = carry?.get()
  if (carry && (held?.amount !== now.amount || held.side !== now.side)) carry.set(now)
}

export function DepositFromWalletModal({
  l1,
  walletLabel,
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
  carry,
  onChangeOrigin,
  onBack,
  onChangeWallet,
}: {
  l1: ReturnType<typeof useL1Wallet>
  /** Names the connected account in place of the wallet's own name, such as a saved wallet's. */
  walletLabel?: string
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
  /** The amount typed on another sheet, which this one starts from and keeps. */
  carry?: AmountCarry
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
  const { page } = useSession()
  const { config } = page
  const isSandbox = config.network === Network.SANDBOX
  const [initial] = useState(() => carry?.get())
  const [amount, setAmount] = useState(
    fixedAmount ?? (initial?.side === "to" ? initial.amount : ""),
  )
  // Dev `/deposit?mock=` starts at the mocked phase.
  const seed = import.meta.env.DEV && !payee ? mockDeposit(page)?.seed?.fund : undefined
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
  // The fee the review was entered with, and whether it has moved since.
  const [review, setReview] = useState<{ fee: string | undefined; changed: boolean }>(() => ({
    fee: seed && seed.phase !== "form" ? fee : undefined,
    changed: seed?.feeChanged ?? false,
  }))
  if (phase !== "form" && fee != null && fee !== review.fee) {
    // A fee first read on the review was never shown, so it is no change.
    setReview({ fee, changed: review.changed || review.fee !== undefined })
  }
  const enterReview = () => {
    setReview({ fee, changed: false })
    setPhase("ready")
  }
  const { copied, copy: copyText } = useCopy()
  // Desktop launcher: no wallet extension in its profile, the transfer is approved in the default
  // browser, so there is no connected account to screen or to check a balance against.
  const bridgeMode = isDesktopL1SubmitActive()
  // The account a transfer started from, shown until it ends whatever the wallet switches to.
  const [sendingFrom, setSendingFrom] = useState<Hex | null>()
  const account = phase === "depositing" && sendingFrom !== undefined ? sendingFrom : l1.account
  // Read through the app's own L1 node, so the wallet's current chain does not matter.
  const balance = useL1TokenBalance({ account, token: token.address, pace: useSession().page.pace })
  // A later read supersedes the balance a rejected transfer reported.
  const [read, setRead] = useState(balance)
  if (read !== balance) {
    setRead(balance)
    setShortfall(undefined)
  }
  const { verdict, cleared, rescreen } = useScreenedAddress(account, "deposit")
  const prompt = useWalletPrompt()
  const session = useSession()
  const stalled = useWalletPromptStall(phase === "depositing" && stage === "sending")
  // Back to the review; the transfer the wallet still holds is handled when it answers.
  const cancelPrompt = () => {
    prompt.cancel()
    setStage(undefined)
    setPhase("ready")
  }

  // Any precision the token has: a MAX balance keeps its dust.
  const amountOk = !!amount && !amountError(amount, token.decimals)
  const parsed = amountOk ? Number(amount) : NaN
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
  const belowMinimum = Number.isFinite(parsed) && parsed < minimum
  const valid = Number.isFinite(parsed) && !belowMinimum && !!limits && !problem
  const charged = valid ? formatUnits(limits.sendAtomic, token.decimals) : undefined
  // ponytail: sandbox always mints from the token's open faucet, so any connected account can deposit.
  const ceiling = shortfall ?? balance
  const overspent =
    !isSandbox && !bridgeMode && !!charged && !!ceiling && amountExceedsBalance(charged, ceiling)
  // The most the wallet can deposit: its exact balance less the fee, within the published limit.
  const maxToReceive = (() => {
    if (isSandbox || bridgeMode || fixedAmount || !ceiling || fee == null) return undefined
    const feeAtomic = parseUnits(fee, token.decimals)
    const spendable = ceiling.raw > feeAtomic ? ceiling.raw - feeAtomic : 0n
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
    amountAtomic: amountOk ? parseUnits(amount, token.decimals) : undefined,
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
  const actionReason =
    (gatesPass && !capacity.view.canFund ? undefined : preflightNote) ??
    (phase !== "form" && review.changed ? copy.progress.feeChanged : undefined)
  // Set when the From field was typed: what lands follows from it.
  const [sentText, setSentText] = useState(
    fixedAmount === undefined && initial?.side === "from" ? initial.amount : undefined,
  )
  // MAX sticks: the amount follows the balance and fee until it is edited.
  const [maxed, setMaxed] = useState(false)
  if (maxed && maxToReceive !== undefined && (maxToReceive !== amount || sentText !== undefined)) {
    setSentText(undefined)
    setAmount(maxToReceive)
  }
  const enterAmount = (next: string) => {
    setPreflightNote(undefined)
    setMaxed(false)
    setSentText(undefined)
    setAmount(next)
  }
  const enterSent = (next: string) => {
    setPreflightNote(undefined)
    setMaxed(false)
    setSentText(next)
  }
  // A typed From amount sets what lands, at the current fee.
  const received =
    sentText === undefined
      ? undefined
      : sentText && fee != null
      ? receivedAmount(sentText, fee, token.decimals) ?? ""
      : ""
  if (received !== undefined && received !== amount) setAmount(received)
  keepCarried(
    carry,
    sentText === undefined ? { amount, side: "to" } : { amount: sentText, side: "from" },
  )

  const run = async () => {
    if (!canSubmit) return
    if (prompt.openElsewhere) {
      setPreflightNote(prompt.openElsewhere)
      return
    }
    setPhase("depositing")
    setStage(undefined)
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
      await session.fundDeposit({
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
        // eslint-disable-next-line local/message-in-state -- ZKM-1895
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
      // Stopped before any transfer: the review shows the new fee.
      if (e instanceof FundingPreflightError && e.reason === "quote-changed") {
        onFeeChanged?.()
        setReview((r) => ({ ...r, changed: true }))
        setPhase("ready")
        return
      }
      // Stopped before any transfer: the form shows the new capacity.
      if (
        e instanceof FundingPreflightError ||
        e instanceof DesktopRecheckTimeoutError ||
        e instanceof DesktopBridgeUpdateRequiredError ||
        e instanceof DesktopSendOpenError
      ) {
        // eslint-disable-next-line local/message-in-state -- ZKM-1895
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

  const network = isSandbox ? "the sandbox network" : config.l1Chain.name
  const chainSwitch = useScreenFlow(
    {
      wrongChain: !bridgeMode && l1.wrongChain,
      switchNetwork: l1.switchNetwork,
      send: run,
      show: (step: "switching" | "switched" | "ready") => {
        if (step === "switching") setPreflightNote(undefined)
        setPhase(step)
      },
      stuck: () => setPreflightNote(fmt(copy.progress.switchFailed, { network })),
    },
    (live) => openChainSwitch(page.pace, live),
  )

  // No dismissing mid-transfer: the address is single-use and a second sheet could fund it twice.
  const dismiss = () => {
    if (phase !== "depositing") onClose()
  }
  // Back on every step but the transfer itself.
  const back =
    phase === "form"
      ? onBack
      : phase === "ready"
      ? () => {
          setReview({ fee: undefined, changed: false })
          setPhase("form")
        }
      : undefined
  const busy = phase === "switching" || phase === "switched" || phase === "depositing"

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
  const typedError = amountError(sentText ?? amount, token.decimals)
  const typedText = sentText ?? amount
  const typedAny = !!typedText && !typedError && Number(typedText) > 0
  const places = displayDecimals(token.symbol)
  // A figure the sheet derived, or MAX, shows the coin's display decimals; the amount behind it is
  // exact. Typed text shows as typed.
  const floored = (text: string | undefined) =>
    text ? floorTo(parseUnits(text, token.decimals), token.decimals, places) : text
  const swapped = capacitySymbol !== token.symbol
  const browserNote = stage === "awaiting-browser" && submitUrl && (
    <p className="ww-deposit__note">
      {copy.browserOpened} <code>{submitUrl}</code> —{" "}
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        onClick={() => copyText(submitUrl)}
      >
        {copied ? copy.browserCopied : copy.browserCopyLink}
      </button>{" "}
      {copy.browserOpenedEnd}
    </p>
  )
  const toName = payee ? `@${payee}` : handle ? fmt(copy.to, { handle }) : copy.toFallback
  const title = !payee
    ? copy.title
    : fixedAmount
    ? fmt(copy.payTitleAmount, { amount: tokenFigure(fixedAmount, token.symbol), payee })
    : fmt(copy.payTitle, { payee })

  const actionNote = actionReason && !busy && (
    <p className="ww-capacity__reason" data-testid="funding-action-reason">
      {actionReason}
    </p>
  )
  // A typed send that the fee would take whole.
  const belowFee =
    sentText !== undefined &&
    typedAny &&
    fee != null &&
    parseUnits(sentText, token.decimals) <= parseUnits(fee, token.decimals)
  const showBalance = !bridgeMode && !!account
  const formView = (
    <AmountStep
      title={title}
      pill={
        account && !bridgeMode
          ? {
              name: walletLabel ?? l1.walletName ?? copy.walletFallback,
              address: shortL1Addr(account),
            }
          : undefined
      }
      subtitle={from}
      send={{
        who: !bridgeMode && !account ? copy.connect : from,
        onPickWho: fromPick?.onPick,
        whoTestId: fromPick?.testId,
        value: sentText ?? floored(sends) ?? "",
        onChange: fixedAmount ? undefined : enterSent,
        balance: showBalance
          ? {
              figure: coinFigure(
                ceiling ? floorTo(ceiling.raw, ceiling.decimals, places) : "0",
                token.symbol,
              ),
              loading: !ceiling,
            }
          : undefined,
        max:
          showBalance && !fixedAmount
            ? {
                disabled: !maxToReceive,
                onClick: () => {
                  if (!maxToReceive) return
                  enterAmount(maxToReceive)
                  setMaxed(true)
                },
              }
            : undefined,
        asset: {
          icon: <CoinIcon token={token} size={32} />,
          symbol: token.symbol,
          chain: config.l1Chain.name,
          onPick: onChangeOrigin,
        },
      }}
      receive={{
        who: toName,
        value: (sentText !== undefined || maxed ? floored(amount) : amount) ?? "",
        onChange: fixedAmount ? undefined : enterAmount,
        // Unswapped, what lands is the send less the fee, exactly.
        approx: sentText !== undefined && swapped,
        fee: !typedAny ? "none" : fee != null ? { figure: usdFigure(fee) } : "unknown",
        feeTestId: "fund-fee",
        asset: {
          icon: <CoinIcon token={settlement} size={32} />,
          symbol: capacitySymbol,
          chain: config.l1Chain.name,
        },
      }}
      errors={overspent ? [copy.overspent] : typedError ? [typedError] : []}
      disabledHint={
        belowFee
          ? fmt(amountCopy.belowFee, { fee: usdFigure(fee!) })
          : belowMinimum
          ? fmt(copy.belowMinimum, { min: usdFigureGrouped(String(minimum)) })
          : undefined
      }
      notices={
        <>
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
          {account && !cleared && (
            <ScreeningNotice
              verdict={verdict}
              checkingCopy="Checking your wallet…"
              blockedFallback="This wallet can't be used to deposit. Connect a different one."
              errorCopy="Couldn't verify your wallet. Check your internet connection or try another wallet."
              onRetry={rescreen}
            />
          )}
          {actionNote}
        </>
      }
      button={{ title: copy.review, disabled: !canStart, onClick: enterReview }}
    />
  )
  const sending = charged ?? sends ?? "0"
  const reviewView = (
    <DepositReview
      icon={<CoinIcon token={token} />}
      title={title}
      from={from}
      to={toName}
      toDetail={!payee && handle ? copy.toFallback : undefined}
      token={[
        { label: token.symbol, icon: <CoinIcon token={token} size={16} badge={false} /> },
        ...(swapped
          ? [
              {
                label: capacitySymbol,
                icon: <CoinIcon token={settlement} size={16} badge={false} />,
              },
            ]
          : []),
      ]}
      send={tokenFigure(sending, token.symbol)}
      receive={tokenFigure(amount, capacitySymbol)}
      feeUsd={fee != null ? usdFigure(fee) : "--"}
      totalUsd={usdFigure(sending)}
      network={{ hops: [config.l1Chain.name], arrivesInMinutes: minutes }}
      callout={
        phase === "depositing"
          ? stage && STAGE_LABEL[stage]
          : phase === "switching" || phase === "switched"
          ? fmt(copy.progress.switchChain, { network })
          : undefined
      }
      notices={
        <>
          {browserNote}
          {actionReason && !busy && <Warning title={actionReason} testId="funding-action-reason" />}
        </>
      }
      button={{
        title: payee ? copy.payButton : fmt(copy.send, { coin: token.symbol }),
        loading: busy,
        disabled: !canStart,
        onClick: () => void chainSwitch.send(),
      }}
    />
  )

  return (
    <Modal
      variant="bare"
      label={copy.title}
      className="ww-deposit-warning ww-deposit-sheet ww-bridge-sheet"
      step={phase === "form" ? "form" : "review"}
      stepDepth={phase === "form" ? 0 : 1}
      onClose={phase === "depositing" ? undefined : onClose}
    >
      {back && (
        <div className="ww-deposit-warning__back">
          <CornerButton kind="back" onClick={back} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={dismiss} />
      </div>
      {phase === "form" ? formView : reviewView}
      {phase === "switched" && !l1.wrongChain && <ChainReached onReached={chainSwitch.reached} />}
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

/** Shown once the wallet reports the expected chain mid-switch: its opening carries on the send. */
function ChainReached({ onReached }: { onReached: () => void }) {
  useOpened(onReached)
  return null
}
