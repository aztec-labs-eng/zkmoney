/**
 * Withdraw on a deployment whose portal is frozen: one button that refunds all the account's funds
 * to the user's own L1 wallet, which sends each refund itself. There is no amount to choose.
 */
import { useEffect, useState } from "react"
import { isAddress, type Address, type Hex } from "viem"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TextField,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { HashRow, l1TxUrl } from "../../ui/detailRows"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitStage,
} from "../deposit/sipaRecovery"
import { ExitWalletRow } from "./ExitWalletRow"
import { frozenExitRuntime, frozenExitSummary, runFrozenExit } from "./frozenExit"
import { usePortalFrozen } from "./portalFrozen"

const STAGE_LABEL: Record<L1ExitStage | "proving", string> = {
  "proving": "Preparing your withdrawal",
  "signing": "Approve the transfer in your wallet",
  "awaiting-browser": "Approve the transfer in your browser",
  "confirming": "Waiting for Ethereum confirmation",
}

const EXPLAINER =
  "Everything moves at once. The gas is paid in ETH from your wallet. Large balances need more than one transfer."

type Summary = { refundable: bigint; waiting: bigint }
type Done = { refunded: bigint; hashes: Hex[]; left: bigint; to: Address }

export function FrozenExitScreen() {
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  // The build can freeze before its portal does, and refunds need the frozen portal.
  const portalFrozen = usePortalFrozen()
  const [destination, setDestination] = useState("")
  const [summary, setSummary] = useState<Summary>()
  const [scan, setScan] = useState(0)
  const [scanFailed, setScanFailed] = useState(false)
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [sent, setSent] = useState<{ refunded: bigint; hashes: Hex[] }>()
  const [done, setDone] = useState<Done>()

  const chain =
    obsidionWallet && obsidionAccount ? { wallet: obsidionWallet, account: obsidionAccount } : null

  useEffect(() => {
    if (!chain || !portalFrozen) return
    let live = true
    setSummary(undefined)
    setScanFailed(false)
    frozenExitRuntime(chain)
      .then(frozenExitSummary)
      .then((s) => live && setSummary(s))
      .catch((e) => {
        if (!live) return
        setScanFailed(true)
        showReportableError(e, "withdraw:frozen-scan")
      })
    return () => {
      live = false
    }
  }, [chain?.wallet, chain?.account, portalFrozen, scan])

  const typedValid = isAddress(destination)
  // The desktop helper page picks its account after the refund is proven, so the user names it.
  const to = bridgeMode ? (typedValid ? (destination as Address) : null) : l1.account
  const { verdict, cleared, rescreen } = useScreenedAddress(to, "withdraw")
  const ready =
    !!chain && !!to && cleared && (bridgeMode || !l1.wrongChain) && !!summary?.refundable
  const working = !!stage

  const submit = async () => {
    if (!chain || !to) return
    setStage("proving")
    setSent(undefined)
    try {
      const runtime = await frozenExitRuntime(chain, to)
      const channel = bridgeMode
        ? desktopBridgeChannel({
            destination: to,
            chainId: config.l1ChainId,
            publicClient: l1PublicClient(config),
            display: { title: "Withdraw from zk.money", lines: [["To", to]] },
            onStage: setStage,
          })
        : await injectedWalletChannel(config, { from: to, onStage: setStage })
      const result = await runFrozenExit(runtime, channel, (progress) => {
        setSent(progress)
        setStage("proving")
      })
      setDone({
        refunded: result.refunded,
        hashes: result.hashes,
        left: result.stranded + result.waiting,
        to,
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
              {done ? `${usdAtomicFloor(done.refunded)} withdrawn` : "Review your withdrawal"}
            </GradientText>
          </span>
          <span className="ww-modal__head-slot" />
        </div>

        {done ? (
          <div className="ww-deposit__fields">
            <div style={{ textAlign: "center" }}>
              <DoubleCheckIcon size={40} />
              <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45 }}>
                It's in your wallet ({shortL1Addr(done.to)}).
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
            {!working &&
              (bridgeMode ? (
                <TextField
                  label="Your Ethereum address"
                  placeholder="0x…"
                  value={destination}
                  onChange={setDestination}
                  error={
                    destination && !typedValid ? "That isn't a valid Ethereum address" : undefined
                  }
                />
              ) : (
                <ExitWalletRow l1={l1} chainName={config.l1Chain.name} />
              ))}
            {to && !cleared && (
              <ScreeningNotice
                verdict={verdict}
                checkingCopy="Checking address…"
                blockedFallback="This address can't be used here. Use a different one."
                errorCopy="Couldn't verify this address. Check your internet connection and retry."
                onRetry={rescreen}
              />
            )}
            <div>
              <ConfirmationSheetDetailRow
                label="Amount"
                value={
                  !portalFrozen
                    ? "Waiting for network"
                    : summary
                    ? usdAtomicFloor(summary.refundable)
                    : scanFailed
                    ? "Couldn't find your funds"
                    : "Finding your funds…"
                }
              />
              {!!summary?.waiting && (
                <ConfirmationSheetDetailRow
                  label="Not yet withdrawable"
                  value={usdAtomicFloor(summary.waiting)}
                />
              )}
              <ConfirmationSheetDetailRow
                label="Network fee"
                value="Gas in ETH, from your wallet"
              />
            </div>
            <div className="ww-withdraw__warning" data-tone="error" role="note">
              <span className="ww-withdraw__warning-head">
                <Icon name="shield-exclamation" size={16} />
                This cannot be undone
              </span>
              <div className="ww-withdraw__warning-body">
                <p>Funds leave zk.money for good once sent.</p>
              </div>
            </div>
            {!working && sent && (
              <>
                <p className="ww-sheet__note">
                  {usdAtomicFloor(sent.refunded)} already sent. Withdraw again to send the rest.
                </p>
                {sent.hashes.map((hash) => (
                  <HashRow key={hash} label="Transaction ID" hash={hash} url={l1TxUrl(hash)} />
                ))}
              </>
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
            ) : scanFailed ? (
              <PrimaryGradientButton
                title="Try again"
                onClick={() => setScan((n) => n + 1)}
                style={{ width: "100%", height: 48 }}
              />
            ) : (
              <PrimaryGradientButton
                title="Confirm withdrawal"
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
