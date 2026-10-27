import { useEffect, useState } from "react"
import { formatUnits, isAddress, parseUnits, type Address } from "viem"
import {
  goldUsdValue,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { tokenAmountFigure, usdAtomicFloor } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { LimitsRow } from "../deposit/DepositAddressSheet"
import type { WithdrawStage } from "../withdraw/withdrawGateway"
import { quoteGoldWithdrawal, submitGoldWithdrawal, type GoldWithdrawalQuote } from "./goldGateway"
import type { GoldView } from "./useGold"

const STAGE_COPY: Record<WithdrawStage, string> = {
  building: "Preparing the withdrawal…",
  proving: "Proving the withdrawal…",
  submitting: "Sending the withdrawal…",
}

/** The base units of a typed gold amount; undefined for text the token cannot hold. */
export function parseGoldAmount(text: string, decimals: number): bigint | undefined {
  const trimmed = text.trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined
  if ((trimmed.split(".")[1]?.length ?? 0) > decimals) return undefined
  const atomic = parseUnits(trimmed, decimals)
  return atomic > 0n ? atomic : undefined
}

/**
 * Withdraw gold to an Ethereum address: the address and the amount in troy ounces, then a quote of the fee and the
 * relayer tip, both paid in gold, and one sponsored burn. The recipient gets the token itself, not dollars.
 */
export function GoldWithdrawSheet({ gold, onClose }: { gold: GoldView; onClose: () => void }) {
  const token = gold.token!
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const [recipient, setRecipient] = useState("")
  const [amountText, setAmountText] = useState("")
  const validRecipient = isAddress(recipient.trim()) ? (recipient.trim() as Address) : null
  const { screener, verdict, cleared, rescreen } = useScreenedAddress(validRecipient, "withdraw")
  const amount = parseGoldAmount(amountText, token.decimals)
  const overBalance = amount !== undefined && gold.balance !== undefined && amount > gold.balance

  const [quote, setQuote] = useState<GoldWithdrawalQuote>()
  const [quoteError, setQuoteError] = useState<string>()
  useEffect(() => {
    setQuote(undefined)
    setQuoteError(undefined)
    if (amount === undefined) return
    let live = true
    const timer = setTimeout(() => {
      quoteGoldWithdrawal(amount).then(
        (next) => live && setQuote(next),
        (err: unknown) => {
          console.warn("[gold] withdrawal quote failed:", err)
          if (live) setQuoteError("The fees can't be priced right now. Try again in a moment.")
        },
      )
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [amount])

  const [stage, setStage] = useState<WithdrawStage>()
  const [error, setError] = useState<string>()
  const ready =
    !!validRecipient &&
    cleared &&
    amount !== undefined &&
    !overBalance &&
    !!quote &&
    quote.net > 0n &&
    !!obsidionWallet &&
    !!obsidionAccount &&
    !!tokenService &&
    !!contractService &&
    stage === undefined

  const figure = (atomic: bigint) => tokenAmountFigure(atomic, token.decimals, token.symbol)
  const dollars = (atomic: bigint) =>
    quote ? ` (${usdAtomicFloor(goldUsdValue(atomic, quote.usdPerToken, token.decimals))})` : ""

  const submit = () => {
    if (!ready) return
    setError(undefined)
    setStage("building")
    submitGoldWithdrawal(
      {
        wallet: obsidionWallet!,
        account: obsidionAccount!,
        tokenService: tokenService!,
        contractService: contractService!,
        screener,
      },
      validRecipient!,
      amount!,
      setStage,
    ).then(onClose, (err: unknown) => {
      setStage(undefined)
      setError(err instanceof Error ? err.message : "The withdrawal failed.")
    })
  }

  return (
    <Modal title="Withdraw gold" onClose={stage === undefined ? onClose : undefined}>
      <div className="ww-gold-sheet" data-testid="gold-withdraw-sheet">
        <GradientText size={20} weight={700}>
          Withdraw gold to Ethereum
        </GradientText>
        <p className="ww-gold__fine">
          The address receives {token.symbol} on Ethereum. One {token.symbol} is one troy ounce of
          gold.
        </p>
        <TextField
          label="Ethereum address"
          value={recipient}
          onChange={setRecipient}
          placeholder="0x…"
          error={recipient && !validRecipient ? "Enter an Ethereum address" : undefined}
        />
        {validRecipient && (
          <ScreeningNotice
            verdict={verdict}
            checkingCopy="Checking the address…"
            blockedFallback="This address can't receive withdrawals"
            errorCopy="The address can't be checked right now."
            onRetry={rescreen}
          />
        )}
        <TextField
          label={`Amount (troy ounces of ${token.symbol})`}
          value={amountText}
          onChange={setAmountText}
          inputMode="decimal"
          placeholder="0.0"
          error={
            amountText && amount === undefined
              ? `Enter an amount with up to ${token.decimals} decimal places`
              : overBalance
              ? "More than your gold balance"
              : undefined
          }
        />
        {gold.balance !== undefined && (
          <button
            type="button"
            className="zkm-btn-reset ww-gold__link"
            data-testid="gold-withdraw-max"
            onClick={() => setAmountText(formatUnits(gold.balance!, token.decimals))}
          >
            Use the whole balance: {figure(gold.balance)}
          </button>
        )}
        {quote && (
          <div className="ww-gold__rows">
            <LimitsRow
              label="Protocol fee"
              value={figure(quote.withdrawalFee)}
              testId="gold-withdraw-fee"
            />
            <LimitsRow
              label="Relayer tip"
              value={figure(quote.relayerTip)}
              testId="gold-withdraw-tip"
            />
            <LimitsRow
              label="You receive"
              value={`${figure(quote.net)}${dollars(quote.net)}`}
              testId="gold-withdraw-net"
            />
          </div>
        )}
        {quote && quote.net === 0n && (
          <p className="ww-gold__fine" role="alert">
            Withdraw more than {figure(quote.withdrawalFee + quote.relayerTip)}, which the fees
            take.
          </p>
        )}
        {quoteError && (
          <p className="ww-gold__fine" role="alert">
            {quoteError}
          </p>
        )}
        {error && (
          <p className="ww-gold__fine" role="alert" data-testid="gold-withdraw-error">
            {error}
          </p>
        )}
        <PrimaryGradientButton
          title={stage ? STAGE_COPY[stage] : "Withdraw gold"}
          isLoading={stage !== undefined}
          isDisabled={!ready}
          onClick={submit}
          testId="gold-withdraw-submit"
        />
      </div>
    </Modal>
  )
}
