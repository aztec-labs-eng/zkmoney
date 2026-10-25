/**
 * Withdraw while old versions hold the account's funds: one run refunds all of them. Withdraw to
 * Ethereum sends them privately to any address. Withdraw with my own wallet sends each refund from
 * the user's Ethereum wallet, which pays the gas. Funds on this version stay.
 */
import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { isAddress, type Address, type Hex } from "viem"
import { savingsValue, useSavingsPosition } from "@obsidion/front-core"
import { estimateFrozenSelfRefundCost, planFrozenSelfRefunds } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { usdAtomicFloor } from "../../ui/format"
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
import { zkMoneyExit, type ZkMoneyExitStage, type ZkMoneyQuote } from "./zkMoneyExit"
import { ZkDestination, ZkDone, ZkProgress, ZkReview } from "./zkMoneyRoute"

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

/** The own-wallet route's gas, in USD: every refund it sends, at the withdrawal subsidy's model. */
async function refundGasUsd(sources: readonly WithdrawableSource[]) {
  const config = getConfig()
  const subsidy = (await getOxideTuple(config)).withdrawalSubsidy
  if (!subsidy) return undefined
  // One unread source would make a total that leaves out its refunds, so any failure drops the figure.
  const plans = await Promise.all(
    sources.map(async (ws) => {
      const { runtime } = await openOldVersionExit(ws)
      return planFrozenSelfRefunds(await runtime.candidates({})).map((batch) => batch.kind)
    }),
  )
  const kinds = plans.flat()
  if (!kinds.length) return undefined
  return (await estimateFrozenSelfRefundCost(l1PublicClient(config), subsidy as Address, kinds)).usd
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
  const [gasUsd, setGasUsd] = useState<bigint>()
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [sent, setSent] = useState<FrozenExitSent>()
  const [done, setDone] = useState<FrozenExitDone>()
  const [view, setView] = useState<"choose" | "connect" | "review" | "destination" | "zk-review">(
    "choose",
  )
  const [zk] = useState(zkMoneyExit)
  const [route, setRoute] = useState<"zk-money" | "wallet">("zk-money")
  const [typed, setTyped] = useState("")
  const [checked, setChecked] = useState(false)
  const [quote, setQuote] = useState<ZkMoneyQuote>()
  const [feeFailed, setFeeFailed] = useState(false)
  const [signing, setSigning] = useState(false)
  const [zkStage, setZkStage] = useState<ZkMoneyExitStage>()
  const [zkDone, setZkDone] = useState<{ sent: bigint; left: bigint; hash?: Hex; to: Address }>()
  const zkRoute = route === "zk-money"
  const shareUsd = (shares: bigint) =>
    sharePrice === undefined ? shares : savingsValue(shares, sharePrice)
  const fee = quote && quote.tips.main + shareUsd(quote.tips.savings)
  const moving = quote && quote.moving.main + shareUsd(quote.moving.savings)
  // Each refund's dollar figure is saved, so Savings waits for a real share price.
  const priced = !quote?.moving.savings || sharePrice !== undefined
  const sourceUsd = (source: WithdrawableSource, amount: bigint) =>
    source.savings ? shareUsd(amount) : amount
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
  // The estimate is optional: without it the screens name the gas without a figure.
  useEffect(() => {
    let live = true
    setGasUsd(undefined)
    refundGasUsd(opened.current)
      .then((usd) => live && setGasUsd(usd))
      .catch((e) => console.warn("withdraw: gas estimate failed", e))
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
    if (done || zkDone) return noteOldVersionWithdrawn
  }, [done, zkDone])
  useEffect(() => {
    let live = true
    // A quote from before the last run must not price the next one.
    setQuote(undefined)
    setFeeFailed(false)
    zk.fee(opened.current)
      .then((next) => live && setQuote(next))
      .catch((e) => {
        if (!live) return
        setFeeFailed(true)
        showReportableError(e, "withdraw:zk-money-fee")
      })
    return () => {
      live = false
    }
  }, [zk, scan])

  // The desktop helper page picks its account after the refund is proven, so the user names it and
  // the helper refuses any other payer.
  const to = zkRoute
    ? isAddress(typed)
      ? (typed as Address)
      : null
    : bridgeMode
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

  const submitZk = async () => {
    if (!to) return
    setSigning(false)
    setZkStage("preparing")
    try {
      const result = await runOperation(
        { operationId: crypto.randomUUID(), flow: "withdraw", summary: "Withdraw old version" },
        () => zk.run(opened.current, to, setZkStage, sourceUsd),
      )
      if (mounted.current) setZkDone({ ...result, to })
      else noteOldVersionWithdrawn()
    } catch (e) {
      noteOldVersionWithdrawn()
      if (!isFlowCancelled(e))
        showReportableError(e, "withdraw:zk-money", { title: "Withdrawal stopped" })
      setScan((n) => n + 1)
    } finally {
      setZkStage(undefined)
    }
  }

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

  if (zkDone) return <ZkDone {...zkDone} fee={fee ?? 0n} onClose={home} />
  if (zkStage && to)
    return (
      <ZkProgress
        stage={zkStage}
        to={to}
        receive={(moving ?? total) > (fee ?? 0n) ? (moving ?? total) - (fee ?? 0n) : 0n}
      />
    )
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

  const status = funds ? undefined : failed ? "Couldn't find your funds" : "Finding your funds…"
  if (view === "destination")
    return (
      <ZkDestination
        destination={typed}
        onDestination={(value) => {
          setTyped(value)
          setChecked(false)
        }}
        checked={checked}
        onChecked={setChecked}
        to={to}
        screening={screening}
        onContinue={() => setView("zk-review")}
        onBack={() => setView("choose")}
      />
    )
  if (view === "zk-review" && to)
    return (
      <ZkReview
        to={to}
        amount={moving ?? total}
        fee={refundable && moving && priced ? fee : undefined}
        status={status ?? (moving === 0n ? "Nothing to send yet" : undefined)}
        failed={unread || feeFailed}
        signing={signing}
        onRetry={() => setScan((n) => n + 1)}
        onWithdraw={() => setSigning(true)}
        onSign={() => void submitZk()}
        onCancelSign={() => setSigning(false)}
        onBack={() => setView("destination")}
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
        status={status}
        gasUsd={gasUsd}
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
          <Primary title="Continue" onClick={() => setView(zkRoute ? "destination" : "connect")} />
          <Tertiary onClick={() => openMigrationDialog()}>Upgrade instead</Tertiary>
        </>
      }
    >
      <div className="ww-wf__options" role="radiogroup" aria-label="How to withdraw">
        <Option
          checked={zkRoute}
          title="Withdraw to Ethereum"
          body="The fee comes out of the amount. No ETH needed."
          meta={
            fee !== undefined
              ? `Fee ~${usdAtomicFloor(fee)}`
              : feeFailed
              ? "Couldn't read the fee"
              : "Fee …"
          }
          onSelect={() => setRoute("zk-money")}
        />
        <Option
          checked={!zkRoute}
          title="Withdraw with my own wallet"
          body="Connect a wallet and pay the gas from it in ETH."
          meta={gasUsd === undefined ? undefined : `Gas ~${usdAtomicFloor(gasUsd)} in ETH`}
          onSelect={() => setRoute("wallet")}
        />
      </div>
      <Fact>Upgrading keeps your tag and balance</Fact>
    </WithdrawFrame>
  )
}
