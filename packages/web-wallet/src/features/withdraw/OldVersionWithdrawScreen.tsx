/**
 * Withdraw while an old version holds the account's funds: one press refunds all of them to the
 * connected Ethereum wallet, which sends each refund and pays its gas. Funds on this version stay.
 * One old version per run: the next Withdraw offers any other.
 */
import { useEffect, useRef, useState } from "react"
import { formatUnits, isAddress, type Address } from "viem"
import { useBalance } from "@obsidion/front-core"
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
import { shortL1Addr } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitStage,
} from "../deposit/sipaRecovery"
import {
  noteOldVersionWithdrawn,
  openOldVersionExit,
  skipUnrefundableSource,
  useWithdrawableSources,
} from "../migration/oldVersionWithdraw"
import { isFlowCancelled, runOperation } from "../operations/operations"
import { ExitWalletRow } from "./ExitWalletRow"
import { frozenExitSummary, runFrozenExit } from "./frozenExit"

const STAGE_LABEL: Record<L1ExitStage | "proving", string> = {
  "proving": "Preparing your withdrawal",
  "signing": "Approve the transfer in your wallet",
  "awaiting-browser": "Approve the transfer in your browser",
  "confirming": "Waiting for Ethereum confirmation",
}

type Read = { refundable: bigint; waiting: bigint; symbol: string; decimals: number }

export function OldVersionWithdrawScreen() {
  const config = getConfig()
  const [source] = useWithdrawableSources()
  const { walletBalance } = useBalance()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  // The source the screen opened with: a scan after the withdrawal must not reset it.
  const opened = useRef(source!)
  const [destination, setDestination] = useState("")
  const [read, setRead] = useState<Read>()
  const [scan, setScan] = useState(0)
  const [scanFailed, setScanFailed] = useState(false)
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [sent, setSent] = useState(0n)
  const [done, setDone] = useState<{ left: bigint; to: Address }>()
  const format = (value: bigint) => read && `${formatUnits(value, read.decimals)} ${read.symbol}`

  useEffect(() => {
    let live = true
    setRead(undefined)
    setScanFailed(false)
    openOldVersionExit(opened.current)
      .then(async (exit) => ({ ...(await frozenExitSummary(exit.runtime)), ...exit }))
      .then((next) => live && setRead(next))
      .catch((e) => {
        if (!live) return
        setScanFailed(true)
        showReportableError(e, "withdraw:old-version-scan")
      })
    return () => {
      live = false
    }
  }, [scan])
  useEffect(() => {
    if (read && !read.refundable && !done) skipUnrefundableSource(opened.current.source)
  }, [read, done])
  // Read again once the user leaves: before that, the gate would replace this screen.
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )
  useEffect(() => {
    if (done) return noteOldVersionWithdrawn
  }, [done])

  const typedValid = isAddress(destination)
  // The desktop helper page picks its account after the refund is proven, so the user names it.
  const to = bridgeMode ? (typedValid ? (destination as Address) : null) : l1.account
  const { verdict, cleared, rescreen } = useScreenedAddress(to, "withdraw")
  const ready = !!to && cleared && (bridgeMode || !l1.wrongChain) && !!read?.refundable
  const working = !!stage

  const submit = async () => {
    if (!to) return
    setStage("proving")
    setSent(0n)
    let moved = false
    try {
      const result = await runOperation(
        { operationId: crypto.randomUUID(), flow: "withdraw", summary: "Withdraw old version" },
        async () => {
          const exit = await openOldVersionExit(opened.current, to)
          const channel = bridgeMode
            ? desktopBridgeChannel({
                destination: to,
                chainId: config.l1ChainId,
                publicClient: l1PublicClient(config),
                display: { title: "Withdraw from zk.money", lines: [["To", to]] },
                onStage: setStage,
              })
            : await injectedWalletChannel(config, { from: to, onStage: setStage })
          return exit.lock(() =>
            runFrozenExit(exit.runtime, channel, (progress) => {
              moved = true
              setSent(progress.refunded)
              setStage("proving")
            }),
          )
        },
      )
      if (mounted.current) setDone({ left: result.stranded + result.waiting, to })
      else noteOldVersionWithdrawn()
    } catch (e) {
      if (moved) noteOldVersionWithdrawn()
      if (!isFlowCancelled(e) && !isWalletRejection(e))
        showReportableError(e, "withdraw:old-version", { title: "Withdrawal stopped" })
      setScan((n) => n + 1)
    } finally {
      setStage(undefined)
    }
  }

  return (
    <div className="ww-panel ww-deposit ww-withdraw" data-testid="old-version-withdraw">
      <div className="ww-deposit__stealth">
        <div className="ww-withdraw__head ww-modal__head">
          <span className="ww-modal__head-slot" />
          <span className="ww-modal__head-title">
            <GradientText size={24} weight={700}>
              {done ? `${format(sent)} withdrawn` : "Review your withdrawal"}
            </GradientText>
          </span>
          <span className="ww-modal__head-slot" />
        </div>

        {done ? (
          <div className="ww-deposit__fields" style={{ textAlign: "center" }}>
            <DoubleCheckIcon size={40} />
            <p className="ww-sheet__note">
              It's in your wallet ({shortL1Addr(done.to)}).
              {done.left > 0n && ` ${format(done.left)} can't be withdrawn yet. Come back later.`}
            </p>
          </div>
        ) : (
          <div className="ww-deposit__fields">
            <p className="ww-sheet__note" style={{ margin: 0 }}>
              Everything moves at once. The gas is paid in ETH from your wallet. Large balances need
              more than one transfer.
            </p>
            <div>
              <ConfirmationSheetDetailRow
                label="Amount"
                value={
                  scanFailed
                    ? "Couldn't find your funds"
                    : format(read?.refundable ?? 0n) ?? "Finding your funds…"
                }
              />
              {!!read?.waiting && (
                <ConfirmationSheetDetailRow
                  label="Not yet withdrawable"
                  value={format(read.waiting)!}
                />
              )}
              <ConfirmationSheetDetailRow
                label="Network fee"
                value="Gas in ETH, from your wallet"
              />
            </div>
            {Number(walletBalance) > 0 && (
              <p className="ww-sheet__note" data-testid="old-version-withdraw-current">
                Your ${walletBalance} on this version stays in your wallet.
              </p>
            )}
            <div className="ww-withdraw__warning" data-tone="error" role="note">
              <span className="ww-withdraw__warning-head">
                <Icon name="shield-exclamation" size={16} />
                This cannot be undone
              </span>
              <div className="ww-withdraw__warning-body">
                <p>Funds leave zk.money for good once sent.</p>
              </div>
            </div>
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
            {working ? (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <Spinner size={20} />
                  <span style={{ fontSize: 15 }}>
                    {STAGE_LABEL[stage!]}
                    {sent > 0n && ` · ${format(sent)} sent`}
                  </span>
                </div>
                <p className="ww-sheet__note">Keep zk.money open until funds are sent.</p>
              </>
            ) : (
              <>
                {sent > 0n && read && (
                  <p className="ww-sheet__note">
                    {format(sent)} already sent. Withdraw again to send the rest.
                  </p>
                )}
                <PrimaryGradientButton
                  title={scanFailed ? "Try again" : "Confirm withdrawal"}
                  isDisabled={!scanFailed && !ready}
                  onClick={() => (scanFailed ? setScan((n) => n + 1) : void submit())}
                  style={{ width: "100%", height: 48 }}
                />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
