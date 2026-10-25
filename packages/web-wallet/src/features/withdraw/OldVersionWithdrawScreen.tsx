/**
 * Withdraw while old versions hold the account's funds: one run refunds all of them to the user's
 * Ethereum wallet, which sends each refund and pays its gas. Funds on this version stay.
 */
import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { isAddress, type Address } from "viem"
import { savingsValue, useSavingsPosition } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { useScreenedAddress } from "../../ui/screening"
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
  type WithdrawableSource,
} from "../migration/oldVersionWithdraw"
import { openMigrationDialog } from "../migration/migrationDialog"
import { isFlowCancelled, runOperation } from "../operations/operations"
import {
  type FrozenExitDone,
  type FrozenExitSent,
  type FrozenFunds,
  type FrozenSourceFunds,
} from "./frozenExitParts"
import { frozenExitSummary, runFrozenExit } from "./frozenExitRun"
import {
  WalletApprove,
  WalletConnectStep,
  WalletDone,
  WalletPreparing,
  WalletReviewStep,
} from "./ownWalletSteps"
import { Fact, glyphs, Option, Primary, Tertiary, WithdrawFrame } from "./withdrawFlow"

const NONE: FrozenSourceFunds = { refundable: 0n, links: 0n, waiting: 0n }
const add = (a: FrozenSourceFunds, b: FrozenSourceFunds) => ({
  refundable: a.refundable + b.refundable,
  links: a.links + b.links,
  waiting: a.waiting + b.waiting,
})

/** What every source refunds now and what waits, Main and Savings apart. */
async function scanSources(sources: readonly WithdrawableSource[]) {
  const read = (ws: WithdrawableSource) =>
    openOldVersionExit(ws).then(async (exit) => ({
      ...(await frozenExitSummary(exit.runtime)),
      symbol: exit.symbol,
    }))
  const [main, savings] = await Promise.all([
    Promise.all(sources.filter((s) => !s.savings).map(read)),
    Promise.allSettled(sources.filter((s) => s.savings).map(read)),
  ])
  const savingsRead = savings.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
  const total = main.reduce(add, NONE)
  // This version keeps no record of the old version's links, so the refund's count stands.
  const funds: FrozenFunds = { main: total, openLinks: total.links }
  if (savingsRead.length) funds.savings = savingsRead.reduce(add, NONE)
  if (savingsRead.length < savings.length) funds.savingsFailed = true
  return { funds, savingsSymbol: savingsRead[0]?.symbol ?? "sUSDS" }
}

export function OldVersionWithdrawScreen() {
  const config = getConfig()
  const navigate = useNavigate()
  const sources = useWithdrawableSources()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  const sharePrice = useSavingsPosition().position?.sharePrice
  // The sources the screen opened with: a scan after the withdrawal must not reset them.
  const opened = useRef(sources)
  const [destination, setDestination] = useState("")
  const [scanned, setScanned] = useState<{ funds: FrozenFunds; savingsSymbol: string }>()
  const [scan, setScan] = useState(0)
  const [failed, setFailed] = useState(false)
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [sent, setSent] = useState<FrozenExitSent>()
  const [done, setDone] = useState<FrozenExitDone>()
  const [view, setView] = useState<"choose" | "connect" | "review">("choose")
  const shareUsd = (shares: bigint) =>
    sharePrice === undefined ? shares : savingsValue(shares, sharePrice)
  const home = () => navigate("/")
  const funds = scanned?.funds

  useEffect(() => {
    let live = true
    setScanned(undefined)
    setFailed(false)
    scanSources(opened.current)
      .then((next) => live && setScanned(next))
      .catch((e) => {
        if (!live) return
        setFailed(true)
        showReportableError(e, "withdraw:old-version-scan")
      })
    return () => {
      live = false
    }
  }, [scan])
  // Withdraw stops offering what no batch refunds, such as a note above the portal's cap.
  useEffect(() => {
    if (!funds || done) return
    if (!funds.main.refundable)
      opened.current.filter((s) => !s.savings).forEach((s) => skipUnrefundableSource(s.source))
    if (funds.savings && !funds.savings.refundable)
      opened.current.filter((s) => s.savings).forEach((s) => skipUnrefundableSource(s.source))
  }, [funds, done])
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

  // The desktop helper page picks its account after the refund is proven, so the user names it and
  // the helper refuses any other payer.
  const to = bridgeMode
    ? isAddress(destination)
      ? (destination as Address)
      : null
    : l1.wrongChain
    ? null
    : l1.account
  const screening = useScreenedAddress(to, "withdraw")
  const refundable = !!funds && funds.main.refundable + (funds.savings?.refundable ?? 0n) > 0n
  // A run must refund every source, so an unread Savings asks for another scan first.
  const unread = failed || !!funds?.savingsFailed
  const ready = !!to && screening.cleared && refundable && !unread
  const total = funds ? funds.main.refundable + shareUsd(funds.savings?.refundable ?? 0n) : 0n
  const walletName = bridgeMode ? null : l1.walletName

  const submit = async () => {
    if (!to || !funds) return
    setStage("proving")
    setSent(undefined)
    const progress: FrozenExitSent = { refunded: 0n, hashes: [] }
    let left = 0n
    let moved = false
    try {
      await runOperation(
        { operationId: crypto.randomUUID(), flow: "withdraw", summary: "Withdraw old version" },
        async () => {
          const channel = bridgeMode
            ? desktopBridgeChannel({
                destination: to,
                from: to,
                chainId: config.l1ChainId,
                publicClient: l1PublicClient(config),
                display: { title: "Withdraw from zk.money", lines: [["To", to]] },
                onStage: setStage,
              })
            : await injectedWalletChannel(config, { from: to, onStage: setStage })
          // Main first, then Savings, which pays out its own token.
          const order = [
            ...opened.current.filter((s) => !s.savings),
            ...opened.current.filter((s) => s.savings && funds.savings?.refundable),
          ]
          for (const source of order) {
            const usd = (amount: bigint) => (source.savings ? shareUsd(amount) : amount)
            const exit = await openOldVersionExit(source, to)
            let before = 0n
            const result = await exit.lock(() =>
              runFrozenExit(exit.runtime, channel, (batch) => {
                moved = true
                progress.refunded += usd(batch.refunded - before)
                progress.hashes.push(batch.hashes[batch.hashes.length - 1]!)
                before = batch.refunded
                setSent({ ...progress, hashes: [...progress.hashes] })
                setStage("proving")
              }),
            )
            left += usd(result.stranded + result.waiting)
          }
        },
      )
      if (mounted.current) setDone({ ...progress, left, to })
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

  if (done) return <WalletDone done={done} walletName={walletName} onClose={home} />
  if (stage === "proving") return <WalletPreparing sent={sent} bridgeMode={bridgeMode} />
  if (stage)
    return (
      <WalletApprove
        stage={stage}
        walletName={walletName}
        total={total}
        sent={sent}
        bridgeMode={bridgeMode}
      />
    )

  if (view === "connect")
    return (
      <WalletConnectStep
        l1={l1}
        chainName={config.l1Chain.name}
        chainId={config.l1ChainId}
        bridgeMode={bridgeMode}
        destination={destination}
        onDestination={setDestination}
        onBack={() => setView("choose")}
        onContinue={() => setView("review")}
      />
    )
  if (view === "review")
    return (
      <WalletReviewStep
        to={to}
        walletName={walletName}
        screening={screening}
        funds={funds}
        status={funds ? undefined : failed ? "Couldn't find your funds" : "Finding your funds…"}
        shareUsd={shareUsd}
        savingsSymbol={scanned?.savingsSymbol ?? "sUSDS"}
        sent={sent}
        ready={ready}
        failed={unread}
        onRetry={() => setScan((n) => n + 1)}
        onConfirm={() => void submit()}
        onBack={() => setView("connect")}
      />
    )
  return (
    <WithdrawFrame
      onBack={home}
      hero={glyphs.withdraw}
      eyebrow="WITHDRAW"
      title="How do you want to withdraw?"
      compact
      lead="Both send everything to Ethereum: Spendable, Savings and refunded payment links."
      footer={
        <>
          <Primary title="Continue" onClick={() => setView("connect")} />
          <Tertiary onClick={() => openMigrationDialog()}>Upgrade instead</Tertiary>
        </>
      }
    >
      <div className="ww-wf__options" role="radiogroup" aria-label="How to withdraw">
        <Option
          checked={false}
          disabled
          title="Withdraw to Ethereum"
          body="The fee comes out of the amount. No ETH needed."
          meta="Available after the upgrade"
          onSelect={() => {}}
        />
        <Option
          checked
          title="Withdraw with my own wallet"
          body="Connect a wallet and pay the gas from it in ETH."
          onSelect={() => {}}
        />
      </div>
      <Fact>Upgrading keeps your tag and balance</Fact>
    </WithdrawFrame>
  )
}
