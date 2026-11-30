/** The send-from-wallet sheet's flow: Send switches the wallet's chain when it must, then transfers. */
import { formatUnits, type Address, type Hex } from "viem"
import type { Pace } from "@obsidion/core/cadence"
import {
  isHoldRefusal,
  memoryStore,
  type DepositAdmission,
  type PortalCapacityStore,
  type ReadonlyStore,
  type DepositTokenOption,
  saveSendingWallet,
  type SavedWallets,
  type L1TokenBalance,
  type L1Wallet,
  type PlatformErrors,
  type WalletPlatform,
  type WalletPrompt,
  type WalletPromptToken,
  amountBucket,
  lapTimer,
  WalletError,
} from "@obsidion/front-core/headless"
import { failureCode } from "../../failureCode"
import { browserSubmission, holdEnds, type FundDepositParams } from "./fundDeposit"
import { isFundingRefusal, runFundingPreflight, UNKNOWN_CAPACITY } from "./fundingPreflight"
import {
  fundStart,
  fundTransition,
  type FundEvent,
  type FundState,
} from "./fundFromWalletTransition"
import type { FundStart } from "../../deposit/depositStart"
import type { DepositAddress, DepositTarget } from "../../sipa/depositTarget"
import type { SentDeposit } from "../../deposit/sentDepositRecord"

/** How long a wallet that said it switched chains has to report the new chain. */
export const SWITCH_WAIT_MS = 60_000

/** What one Send transfers, as the latest render has it. */
export interface FundTransfer {
  /** What leaves the wallet, display units, fee included. */
  charged: string
  /** What lands, base units. */
  amountAtomic: bigint
  /** The portal's answer for this amount: a refused one sends nothing. */
  admission: DepositAdmission
}

export interface FundInputs {
  /** Every gate passes, the wallet's chain included. */
  canSubmit: boolean
  /** The send must switch the wallet's chain first. */
  wrongChain: boolean
  transfer?: FundTransfer
  account: Hex | null
  walletName: string | null
  /** The balance read the sheet shows. */
  balance?: L1TokenBalance
  deposit: DepositAddress
  token: DepositTokenOption
  fee?: string
  target?: DepositTarget["kind"]
  payee?: string
  /** Sandbox mints from the token's faucet first. */
  mint: boolean
  /** The row's capacity bucket, once its key is known. */
  capacity?: PortalCapacityStore
  onApproving: (submission: string) => Promise<void>
  onNotApproved: (submission: string) => void
  onSent: (sent: SentDeposit) => void
  onSendFailed: () => void
  onSendUnresolved: () => void
  onFeeChanged?: () => void
  onConfirmed?: () => void
}

export interface FundDeps {
  l1Wallet: Pick<L1Wallet, "view" | "switchNetwork">
  /** Where the sheet reports, and how the wallet's and the helper page's failures read. */
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "l1" | "l1Wallet">
  walletPrompt: WalletPrompt
  pace: Pace
  now: () => number
  /** The chain the transfer is sent on. */
  chainId: number
  fundDeposit: (params: FundDepositParams) => Promise<unknown>
  contacts?: SavedWallets | null
  start?: FundStart
  /** The fee the sheet opened with. */
  fee?: string
  report?: PlatformErrors["report"]
}

export interface FundFlow {
  state: ReadonlyStore<FundState>
  start(signal: AbortSignal): void
  review(fee: string | undefined): void
  back(): void
  /** The amount changed: the last send's note goes. */
  typed(): void
  /** Switches the wallet's chain when it must, then transfers. */
  send(): Promise<void>
  /** Back to the review; the transfer the wallet still holds is handled when it answers. */
  cancelPrompt(): void
}

export function openFundFlow(deps: FundDeps, latest: () => FundInputs): FundFlow {
  const { l1Wallet, platform, walletPrompt: prompt, pace, now, chainId } = deps
  const { telemetry } = platform
  const report = deps.report ?? platform.errors.report
  const state = memoryStore<FundState>(fundStart(deps.start, deps.fee))
  const dispatch = (event: FundEvent) => state.set(fundTransition(state.get(), event))
  let ended = new AbortController().signal

  /** True once the wallet reports `chainId`; false at the deadline or when the sheet goes. */
  const reached = async () => {
    const waiting = new AbortController()
    const check = () => l1Wallet.view.get().chainId === chainId && waiting.abort()
    const off = l1Wallet.view.subscribe(check)
    const quit = () => waiting.abort()
    ended.addEventListener("abort", quit)
    check()
    const deadline = now() + SWITCH_WAIT_MS
    while (!waiting.signal.aborted && now() < deadline)
      // eslint-disable-next-line local/timer-in-view -- ZKM-2312
      await pace.wait(deadline - now(), waiting.signal)
    off()
    ended.removeEventListener("abort", quit)
    return l1Wallet.view.get().chainId === chainId
  }

  const run = async () => {
    const inputs = latest()
    const { canSubmit, transfer, deposit, token, payee, capacity } = inputs
    if (!canSubmit || !transfer || transfer.admission.problem) return
    if (prompt.openElsewhere()) {
      return dispatch({ type: "failed", at: "ready", note: { code: "wallet.promptOpen" } })
    }
    dispatch({ type: "depositing", from: inputs.account })
    const elapsed = lapTimer(now)
    // Once the transfer is broadcast the caller owns the UI; this sheet is gone.
    let submitted = false
    let approving: string | undefined
    let request: WalletPromptToken | undefined
    try {
      request = prompt.begin()
      await deps.fundDeposit({
        target: deposit,
        amountDisplay: transfer.charged,
        from: inputs.account ?? undefined,
        walletName: inputs.walletName ?? undefined,
        tokenSymbol: token.symbol,
        token: { address: token.address, decimals: token.decimals, settlesIn: token.settlesIn },
        mint: inputs.mint,
        record: !payee,
        onStage: (stage) => dispatch({ type: "stage", stage }),
        onBrowserSubmit: (url) => dispatch({ type: "browser", url }),
        beforeApprove: (submission) => {
          approving = submission
          return latest().onApproving(submission)
        },
        // A payer's hold is saved before the wallet prompt: the page may close before the hash.
        beforeSend: payee
          ? () => {
              approving = browserSubmission()
              return latest().onApproving(approving)
            }
          : undefined,
        preflight: (fresh) =>
          runFundingPreflight({
            store: capacity,
            required: transfer.admission.required,
            unknownCapacity: UNKNOWN_CAPACITY,
            shownFee: inputs.fee,
            freshFee: inputs.target ? inputs.fee : fresh.feeDisplay,
            now,
          }),
        onSubmitted: (txHash) => {
          submitted = true
          prompt.settle(request)
          if (!payee && inputs.account) {
            const wallet = { address: inputs.account, walletName: inputs.walletName ?? undefined }
            saveSendingWallet(deps.contacts, wallet, now)
          }
          latest().onSent({
            address: deposit.address,
            txHash,
            amount: transfer.charged,
            tokenSymbol: token.symbol,
            tokenAddress: token.address as Address,
            tokenDecimals: token.decimals,
            walletName: inputs.walletName ?? undefined,
            walletAddress: inputs.account ?? undefined,
          })
        },
      })
      latest().onConfirmed?.()
      telemetry.event("deposit_funded", {
        duration_ms: elapsed(),
        funding: "wallet",
        amount_bucket: amountBucket(transfer.amountAtomic, token.decimals),
        ...(inputs.target === "registration" && { registration: true }),
      })
    } catch (e) {
      if (e instanceof WalletError && e.code === "wallet.promptOpen")
        return dispatch({ type: "failed", at: "ready", note: { code: e.code } })
      if (approving && !submitted && holdEnds(approving, e, platform))
        latest().onNotApproved(approving)
      if (!submitted && (prompt.cancelled(request) || platform.l1Wallet.isRejection(e)))
        return dispatch({ type: "failed", at: "ready" })
      telemetry.event("action_failed", { action: "deposit:send", code: failureCode(e) })
      if (submitted) {
        latest().onSendFailed()
        return report(e, "deposit:confirm")
      }
      if (e instanceof WalletError && e.code === "deposit.insufficientBalance") {
        const { raw, display, symbol, decimals } = e.data!
        const balance: L1TokenBalance = {
          raw: BigInt(raw),
          value: Number(formatUnits(BigInt(raw), Number(decimals))),
          display,
          symbol,
          decimals: Number(decimals),
        }
        return dispatch({
          type: "failed",
          at: "form",
          shortfall: { balance, over: inputs.balance },
        })
      }
      // Stopped before any transfer: the form shows why.
      if (isHoldRefusal(e)) return dispatch({ type: "failed", at: "form", note: { code: e.code } })
      // Stopped before any transfer: the review shows the new fee.
      if (isFundingRefusal(e) && e.code === "deposit.feeChanged") {
        latest().onFeeChanged?.()
        return dispatch({ type: "failed", at: "ready", feeChanged: true })
      }
      // Stopped before any transfer: the form shows the new capacity.
      if (isFundingRefusal(e))
        return dispatch({ type: "failed", at: "form", note: { code: e.code } })
      if (platform.l1.isTransferRefused(e))
        return dispatch({ type: "failed", at: "form", note: { error: e } })
      if (platform.l1.isTransferUnresolved(e)) return latest().onSendUnresolved()
      dispatch({ type: "failed", at: "ready" })
      report(e, "deposit:send")
    } finally {
      prompt.settle(request)
    }
  }

  return {
    state: state.readonly,
    start(signal) {
      ended = signal
    },
    review: (fee) => dispatch({ type: "review", fee }),
    back: () => dispatch({ type: "back" }),
    typed: () => dispatch({ type: "typed" }),
    async send() {
      if (!latest().wrongChain) return run()
      dispatch({ type: "switching" })
      if (!(await l1Wallet.switchNetwork(chainId)))
        return dispatch({ type: "switchEnded", stuck: false })
      if (ended.aborted) return
      dispatch({ type: "switched" })
      const landed = await reached()
      if (ended.aborted) return
      dispatch({ type: "switchEnded", stuck: !landed })
      if (landed) await run()
    },
    cancelPrompt() {
      prompt.cancel()
      dispatch({ type: "cancelled" })
    },
  }
}
