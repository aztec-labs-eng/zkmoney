/**
 * Withdraw on a deployment whose portal is frozen: one button that refunds all the account's funds
 * to the connected L1 wallet, which sends each refund itself. There is no amount to choose.
 */
import { useEffect, useState } from "react"
import type { Hex } from "viem"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GradientText,
  PrimaryGradientButton,
  Spinner,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { HashRow, l1TxUrl } from "../../ui/detailRows"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import { injectedWalletChannel, type L1ExitStage } from "../deposit/sipaRecovery"
import { ExitWalletRow } from "./ExitWalletRow"
import { frozenExitRuntime, frozenExitSummary, runFrozenExit } from "./frozenExit"

const STAGE_LABEL: Record<L1ExitStage | "proving", string> = {
  "proving": "Passkey",
  "signing": "Approve in wallet",
  "awaiting-browser": "Approve in your browser",
  "confirming": "On its way",
}

const EXPLAINER =
  "Your funds are safe. Withdraw sends all of them to your connected wallet. It costs gas in ETH from your wallet, and it is public. Large balances take more than one transaction."

type Summary = { refundable: bigint; waiting: bigint }
type Done = { refunded: bigint; hashes: Hex[]; left: bigint }

export function FrozenExitScreen() {
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  const [summary, setSummary] = useState<Summary>()
  const [scan, setScan] = useState(0)
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [sent, setSent] = useState<{ refunded: bigint; hashes: Hex[] }>()
  const [done, setDone] = useState<Done>()

  const chain =
    obsidionWallet && obsidionAccount ? { wallet: obsidionWallet, account: obsidionAccount } : null

  useEffect(() => {
    if (!chain) return
    let live = true
    setSummary(undefined)
    frozenExitRuntime(chain)
      .then(frozenExitSummary)
      .then((s) => live && setSummary(s))
      .catch((e) => live && showReportableError(e, "withdraw:frozen-scan"))
    return () => {
      live = false
    }
  }, [chain?.wallet, chain?.account, scan])

  const ready = !!chain && !!l1.account && !l1.wrongChain && !!summary?.refundable && !bridgeMode
  const working = !!stage

  const submit = async () => {
    if (!chain || !l1.account) return
    setStage("proving")
    setSent(undefined)
    try {
      const runtime = await frozenExitRuntime(chain, l1.account)
      const channel = await injectedWalletChannel(config, { from: l1.account, onStage: setStage })
      const result = await runFrozenExit(runtime, channel, (progress) => {
        setSent(progress)
        setStage("proving")
      })
      setDone({
        refunded: result.refunded,
        hashes: result.hashes,
        left: result.stranded + result.waiting,
      })
    } catch (e) {
      if (!isWalletRejection(e))
        showReportableError(e, "withdraw:frozen-refund", { title: "Withdrawal stopped" })
      setScan((n) => n + 1)
    } finally {
      setStage(undefined)
    }
  }

  return (
    <div className="ww-panel ww-deposit ww-withdraw" data-testid="frozen-exit">
      <div className="ww-deposit__stealth">
        <div className="ww-withdraw__head ww-modal__head">
          <span className="ww-modal__head-slot" />
          <span className="ww-modal__head-title">
            <GradientText size={24} weight={700}>
              {done ? "Done" : "Withdraw to Ethereum"}
            </GradientText>
          </span>
          <span className="ww-modal__head-slot" />
        </div>

        {done ? (
          <div className="ww-deposit__fields">
            <div style={{ textAlign: "center" }}>
              <DoubleCheckIcon size={40} />
              <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45 }}>
                {usdAtomicFloor(done.refunded)} sent to {shortL1Addr(l1.account ?? "")}.
                {done.left > 0n &&
                  ` ${usdAtomicFloor(
                    done.left,
                  )} can't be withdrawn yet. Come back later to withdraw it.`}
              </p>
            </div>
            {done.hashes.map((hash) => (
              <HashRow key={hash} label="Transaction ID" hash={hash} url={l1TxUrl(hash)} />
            ))}
          </div>
        ) : (
          <div className="ww-deposit__fields">
            <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
              {EXPLAINER}
            </p>
            <div>
              <ConfirmationSheetDetailRow
                label="Amount"
                value={summary ? usdAtomicFloor(summary.refundable) : "Finding your funds…"}
              />
              {!!summary?.waiting && (
                <ConfirmationSheetDetailRow
                  label="Not yet withdrawable"
                  value={usdAtomicFloor(summary.waiting)}
                />
              )}
              <ConfirmationSheetDetailRow label="Network" value={config.l1Chain.name} />
            </div>
            {bridgeMode ? (
              <p className="ww-sheet__note">Open zk.money in your browser to withdraw.</p>
            ) : (
              !working && <ExitWalletRow l1={l1} chainName={config.l1Chain.name} />
            )}
            {working ? (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <Spinner size={20} />
                  <span style={{ fontSize: 15 }}>
                    {STAGE_LABEL[stage!]}
                    {sent && ` · ${usdAtomicFloor(sent.refunded)} sent`}
                  </span>
                </div>
                <p className="ww-sheet__note">Keep zk.money open until funds are sent.</p>
              </>
            ) : (
              <PrimaryGradientButton
                title="Withdraw"
                isDisabled={!ready}
                onClick={() => void submit()}
                style={{ width: "100%", height: 48 }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
