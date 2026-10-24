/**
 * Withdraw while old versions hold the account's funds: one press refunds all of them to the user's
 * Ethereum wallet, which sends each refund and pays its gas. Funds on this version stay.
 */
import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { isAddress, type Address } from "viem"
import { savingsValue, useSavingsPosition } from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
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
import { isFlowCancelled, runOperation } from "../operations/operations"
import { ExitWalletRow } from "./ExitWalletRow"
import {
  Eyebrow,
  FrozenExitApprove,
  FrozenExitCard,
  FrozenExitDoneCard,
  FrozenExitPreparing,
  FrozenWalletRoute,
  HashRows,
  HowToSend,
  Lead,
  step,
  TextButton,
  Title,
  type FrozenExitDone,
  type FrozenExitSent,
  type FrozenFunds,
  type FrozenSourceFunds,
} from "./frozenExitParts"
import { frozenExitSummary, runFrozenExit } from "./frozenExitRun"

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
  const ready = !!to && screening.cleared && refundable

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

  if (done) return <FrozenExitDoneCard done={done} onClose={home} />
  if (stage === "proving") return <FrozenExitPreparing sent={sent} bridgeMode={bridgeMode} />
  if (stage) return <FrozenExitApprove stage={stage} sent={sent} bridgeMode={bridgeMode} />

  const connect = !bridgeMode && (!l1.account || l1.wrongChain)
  return (
    <FrozenExitCard>
      <Eyebrow>{step(1)}</Eyebrow>
      <Title>Review your withdrawal</Title>
      <Lead>
        Everything moves at once. The gas is paid in ETH from your wallet. Large balances need more
        than one transfer.
      </Lead>
      <HowToSend />
      <FrozenWalletRoute
        bridgeMode={bridgeMode}
        wallet={<ExitWalletRow l1={l1} chainName={config.l1Chain.name} />}
        destination={destination}
        onDestination={setDestination}
        to={to}
        screening={screening}
        status={funds ? undefined : failed ? "Couldn't find your funds" : "Finding your funds…"}
        funds={funds}
        savingsSymbol={scanned?.savingsSymbol ?? "sUSDS"}
        shareUsd={shareUsd}
      />
      {sent && (
        <>
          <p className="ww-sheet__note">
            {usdAtomicFloor(sent.refunded)} already sent. Withdraw again to send the rest.
          </p>
          <HashRows hashes={sent.hashes} />
        </>
      )}
      {failed ? (
        <PrimaryGradientButton
          title="Try again"
          onClick={() => setScan((n) => n + 1)}
          style={{ width: "100%", height: 48 }}
        />
      ) : connect ? (
        <PrimaryGradientButton
          title={l1.account ? `Switch to ${config.l1Chain.name}` : "Connect your wallet"}
          isDisabled={l1.connecting}
          onClick={() => void (l1.account ? l1.switchNetwork() : l1.connect())}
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
      <TextButton onClick={home}>Back</TextButton>
    </FrozenExitCard>
  )
}
