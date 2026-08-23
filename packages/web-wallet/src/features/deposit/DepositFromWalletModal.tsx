import { useState } from "react"
import { formatUnits, parseUnits, type Hex } from "viem"
import { Network } from "@obsidion/sdk"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { amountBucket, failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { shortAddr } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { amountExceedsBalance, InsufficientL1BalanceError } from "./l1DepositTokenBalance"
import type { useL1Wallet } from "./l1Wallet"
import type { DepositTokenOption } from "./loadDepositFacts"
import { getSipaDepositGateway, type DepositAddress, type DepositStage } from "./sipaGateway"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { useL1TokenBalance } from "./useL1TokenBalance"

const STAGE_LABEL: Partial<Record<DepositStage, string>> = {
  connecting: "Connecting your wallet",
  minting: "Minting test tokens",
  sending: "Approve the transfer in your wallet",
  confirming: "Waiting for L1 confirmation",
  done: "Done",
}

/** Wallet-side amount: what the user wants to land plus the fee, decimal-safe. */
export function chargedAmount(amount: string, fee: string, decimals: number): string | undefined {
  try {
    return formatUnits(parseUnits(amount.trim(), decimals) + parseUnits(fee, decimals), decimals)
  } catch {
    return undefined
  }
}

const fmt = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`

/**
 * Amount entry → confirmation → ERC-20 transfer from the connected L1 wallet to the generated
 * deposit address. `onSent` fires as soon as the wallet has broadcast the transfer, with what the
 * caller needs to show the deposit's progress before the store has a record for it.
 */
export interface SentDeposit {
  address: DepositAddress["address"]
  txHash: Hex
  /** Charged amount, display units. */
  amount: string
  /** Fee, display units. */
  fee: string
  tokenSymbol: string
  walletName?: string
  walletAddress?: Hex
}

export function DepositFromWalletModal({
  l1,
  deposit,
  token,
  fee,
  onClose,
  onSent,
}: {
  l1: ReturnType<typeof useL1Wallet>
  deposit: DepositAddress
  token: DepositTokenOption
  fee?: string
  onClose: () => void
  onSent: (sent: SentDeposit) => void
}) {
  const config = getConfig()
  const isSandbox = config.network === Network.SANDBOX
  const [amount, setAmount] = useState("")
  const [phase, setPhase] = useState<"form" | "confirm" | "depositing">("form")
  const [stage, setStage] = useState<DepositStage>()
  const balance = useL1TokenBalance({ account: l1.account, wrongChain: l1.wrongChain })
  const { verdict, cleared, rescreen } = useScreenedAddress(l1.account, "deposit")

  const parsed = Number.parseFloat(amount)
  const feeNum = Number.parseFloat(fee ?? "") || 0
  const minimum = 1
  const valid = Number.isFinite(parsed) && parsed >= minimum
  // The typed amount is what lands; the wallet is charged that plus the fee.
  const charged = valid ? chargedAmount(amount, fee ?? "0", token.decimals) : undefined
  // ponytail: sandbox always mints (TestERC20 faucet); the deployer account must be the one connected.
  const overspent = !isSandbox && !!charged && !!balance && amountExceedsBalance(charged, balance)
  const canSubmit = !!charged && !overspent && cleared && !l1.wrongChain

  const run = async () => {
    if (!canSubmit) return
    setPhase("depositing")
    const elapsed = lapTimer()
    try {
      await getSipaDepositGateway().deposit({
        target: deposit,
        amountDisplay: charged!,
        from: l1.account ?? undefined,
        walletName: l1.walletName ?? undefined,
        tokenSymbol: token.symbol,
        mint: isSandbox,
        onStage: setStage,
        onSubmitted: (txHash) =>
          onSent({
            address: deposit.address,
            txHash,
            amount: charged!,
            fee: fee ?? "0",
            tokenSymbol: token.symbol,
            walletName: l1.walletName ?? undefined,
            walletAddress: l1.account ?? undefined,
          }),
      })
      fireEvent("deposit_funded", {
        duration_ms: elapsed(),
        amount_bucket: amountBucket(BigInt(Math.floor(parsed)), 0),
      })
    } catch (e) {
      setPhase("confirm")
      if (e instanceof InsufficientL1BalanceError) return
      fireEvent("action_failed", { action: "deposit:send", code: failureCode(e) })
      showReportableError(e, "deposit:send")
    }
  }

  const from = `${l1.walletName ?? "Wallet"} · ${l1.account ? shortAddr(l1.account) : ""}`
  const breakdown = (
    <>
      <div className="ww-deposit__fact">
        <span>Sent</span>
        <b>{charged ? fmt(Number(charged)) : "$--"}</b>
      </div>
      <div className="ww-deposit__fact">
        <span>Fee</span>
        <b>{fee ? fmt(feeNum) : "—"}</b>
      </div>
      <hr className="ww-divider" />
      <div className="ww-deposit__fact">
        <span>Received</span>
        <b>{valid ? fmt(parsed) : "$--"}</b>
      </div>
    </>
  )
  const button = l1.wrongChain ? (
    <PrimaryGradientButton
      title={
        l1.connecting
          ? "Switching…"
          : `Switch to ${isSandbox ? "the sandbox network" : config.l1Chain.name}`
      }
      isLoading={l1.connecting}
      onClick={l1.switchNetwork}
      style={{ width: "100%", height: 48 }}
    />
  ) : phase === "form" ? (
    <PrimaryGradientButton
      title="Deposit money"
      isDisabled={!canSubmit}
      onClick={() => setPhase("confirm")}
      style={{ width: "100%", height: 48 }}
    />
  ) : (
    <PrimaryGradientButton
      title={
        phase === "depositing"
          ? STAGE_LABEL[stage ?? "connecting"] ?? "Working…"
          : "Confirm deposit"
      }
      isLoading={phase === "depositing"}
      onClick={run}
      style={{ width: "100%", height: 48 }}
    />
  )

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal ww-deposit-warning ww-fund" onClick={(e) => e.stopPropagation()}>
        <div className="ww-deposit-warning__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <span className="ww-deposit__connect-icon">
          <Icon name="coins" size={24} color="#fff" />
        </span>

        {phase === "form" ? (
          <>
            <div>
              <GradientText size={24} weight={700}>
                Deposit from {l1.walletName ?? "wallet"}
              </GradientText>
              <div className="ww-fund__addr">{l1.account ? shortAddr(l1.account) : ""}</div>
            </div>
            <div className="ww-fund__fields">
              <span className="ww-fund__label">Amount</span>
              <label className="ww-deposit__input ww-fund__amount">
                <span>
                  <input
                    inputMode="decimal"
                    placeholder={`Minimum ${fmt(minimum)}`}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <small>
                    {overspent
                      ? `Not enough funds — your wallet holds ${balance!.display}`
                      : `$${valid ? parsed : 0}`}
                  </small>
                </span>
                <span className="ww-deposit__pill">
                  <img src={token.icon} alt="" width={16} height={16} />
                  {token.symbol}
                </span>
              </label>
              <div className="ww-deposit__facts">{breakdown}</div>
              {l1.account && !cleared && (
                <ScreeningNotice
                  verdict={verdict}
                  checkingCopy="Checking your wallet…"
                  blockedFallback="This wallet can't be used to deposit. Connect a different one."
                  errorCopy="Couldn't verify your wallet."
                  onRetry={rescreen}
                />
              )}
            </div>
          </>
        ) : (
          <>
            <div>
              <GradientText size={32} weight={700}>
                {fmt(parsed)}
              </GradientText>
              <div className="ww-fund__addr">Deposit</div>
            </div>
            <div className="ww-fund__fields">
              <div className="ww-deposit__facts">
                <div className="ww-deposit__fact">
                  <span>From</span>
                  <b>{from}</b>
                </div>
                <div className="ww-deposit__fact">
                  <span>Token</span>
                  <b>
                    <img src={token.icon} alt="" width={16} height={16} />
                    {token.symbol}
                  </b>
                </div>
                <div className="ww-deposit__fact">
                  <span>Network</span>
                  <b>
                    <img src={ethIcon} alt="" width={16} height={16} />
                    Ethereum (ERC20)
                  </b>
                </div>
                {breakdown}
              </div>
            </div>
          </>
        )}
        {button}
      </div>
    </div>
  )
}
