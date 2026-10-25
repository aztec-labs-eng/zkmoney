/**
 * Withdraw everything from the frozen version: W2's choice, then the zk.money route (W3 to W8) or
 * the own-wallet route (F1). The own-wallet run is `useFrozenExit`; the zk.money run is
 * `runPrivateExit`.
 */
import { useEffect, useState } from "react"
import { getAddress, type Address } from "viem"
import { provingProgress } from "@obsidion/proving-progress"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { showReportableError } from "../../errors/errorModal"
import { l1TxUrl } from "../../ui/detailRows"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { useScreenedAddress } from "../../ui/screening"
import { useFrozenExit } from "../withdraw/useFrozenExit"
import { withdrawingCopy as copy, upgradingCopy } from "./cutoverCopy"
import { WithdrawDoneScreen } from "./DoneScreen"
import { ProgressScreen, type ProgressBanner } from "./ProgressScreen"
import type { CutoverAccount, Step } from "./parts"
import {
  runPrivateExit,
  ZK_MONEY_FEE,
  ZK_MONEY_FEE_LABEL,
  type PrivateExitProgress,
} from "./privateExit"
import { DestinationSheet, ReviewSheet, WorkingSheet, LeaveSheet, type WorkingBeat } from "./sheets"
import {
  WithdrawChoiceScreen,
  type WithdrawRoute,
  type ZkMoneyRouteState,
} from "./WithdrawChoiceScreen"

/** The own-wallet route's gas, in ETH, as the sheet quotes it; it may change. */
export const WALLET_FEE_LABEL = "$1.65"
const WALLET_FEE_USD = 1.65
/** Past this, the sending page says Ethereum is busy (Figma 424:2798). */
const SLOW_AFTER_MS = 10 * 60_000

export interface WithdrawBalances {
  spendable: bigint
  savings: bigint
}

type Stage =
  | { kind: "choice" }
  | { kind: "destination" }
  | { kind: "review"; route: WithdrawRoute; address?: Address }
  | {
      kind: "private"
      address: Address
      progress: PrivateExitProgress
      beat?: WorkingBeat
      leaving?: boolean
    }
  | { kind: "private-done"; address: Address; amount: bigint; hash?: string }

export function WithdrawFlow({
  account,
  balances,
  networkReady,
  upgradeOpen,
  opensAt,
  source,
  onBack,
  onUpgrade,
  onDone,
}: {
  account: CutoverAccount
  balances: WithdrawBalances
  /** v6 has a proven epoch: the zk.money route is open. */
  networkReady: boolean
  upgradeOpen: boolean
  /** When v6 opens, "13:00 UTC". */
  opensAt: string
  /** The retired deployment to refund from; this deployment's own portal when absent. */
  source?: OxideEnvTuple
  onBack: () => void
  onUpgrade: () => void
  onDone: () => void
}) {
  const [stage, setStage] = useState<Stage>({ kind: "choice" })
  const exit = useFrozenExit({ source })
  const total = balances.spendable + balances.savings
  const totalText = usdAtomicFloor(total)
  const lowForZkMoney = total <= ZK_MONEY_FEE
  const lowForWallet = Number(total) / 1e18 < WALLET_FEE_USD
  const zkMoney: ZkMoneyRouteState = !networkReady ? "waiting" : lowForZkMoney ? "low" : "open"
  const walletName = exit.l1.walletName ?? "your wallet"
  // The desktop app approves in the user's browser, not in a wallet of its own.
  const approveWhere = exit.bridgeMode ? copy.browser : walletName
  const figures = {
    total: totalText,
    spendable: usdAtomicFloor(balances.spendable),
    savings: usdAtomicFloor(balances.savings),
  }
  const now = useNow(stage.kind === "private" ? 30_000 : 0)

  // The own-wallet route pays the connected account; the desktop helper names it later.
  const walletTo = exit.bridgeMode ? null : exit.l1.wrongChain ? null : exit.l1.account
  const screening = useScreenedAddress(
    stage.kind === "review" ? (stage.route === "wallet" ? walletTo : stage.address ?? null) : null,
    "withdraw",
  )

  // Connect, then review: the review opens once the wallet is on the right chain.
  useEffect(() => {
    if (stage.kind === "review" && stage.route === "wallet" && !exit.bridgeMode && !walletTo)
      void (exit.l1.account ? exit.l1.switchNetwork() : exit.l1.connect())
    // Once per entry to the review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage.kind])

  const continueFrom = (route: WithdrawRoute) =>
    setStage(route === "zk-money" ? { kind: "destination" } : { kind: "review", route })

  const confirmWallet = async () => {
    if (!walletTo && !exit.bridgeMode) return
    const to = walletTo ?? (stage.kind === "review" ? stage.address : undefined)
    if (!to) return
    await exit.submit(to)
  }

  const confirmPrivate = async (address: Address) => {
    setStage({ kind: "private", address, progress: { phase: "proving" }, beat: "preparing" })
    try {
      const result = await runPrivateExit({ to: address, amount: total }, (progress) =>
        setStage((s) => (s.kind === "private" ? { ...s, progress } : s)),
      )
      setStage({ kind: "private-done", address, amount: total - ZK_MONEY_FEE, hash: result.hash })
    } catch (error) {
      showReportableError(error, "withdraw:private-exit", { title: "Withdrawal stopped" })
      setStage({ kind: "review", route: "zk-money", address })
    }
  }

  // The passkey beat under the zk.money route's proof.
  useEffect(() => {
    if (stage.kind !== "private") return
    const onStart = () => setStage((s) => (s.kind === "private" ? { ...s, beat: "signing" } : s))
    const onEnd = () => setStage((s) => (s.kind === "private" ? { ...s, beat: undefined } : s))
    provingProgress.on("signing-start", onStart)
    provingProgress.on("signing-end", onEnd)
    return () => {
      provingProgress.off("signing-start", onStart)
      provingProgress.off("signing-end", onEnd)
    }
  }, [stage.kind])

  // F1: the own-wallet run, page by page.
  if (exit.done) {
    const done = exit.done
    return (
      <WithdrawDoneScreen
        account={account}
        amount={usdAtomicFloor(done.refunded)}
        wallet={exit.bridgeMode ? "your wallet" : walletName}
        address={shortL1Addr(done.to)}
        txUrl={done.hashes.length === 1 ? l1TxUrl(done.hashes[0]!) : undefined}
        onBack={() => {
          exit.reset()
          onDone()
        }}
      />
    )
  }
  if (exit.stage) {
    const approving = exit.stage === "signing" || exit.stage === "awaiting-browser"
    const confirming = exit.stage === "confirming"
    const steps: Step[] = [
      {
        title: copy.proof,
        status: exit.stage === "proving" ? undefined : upgradingCopy.done,
        state: exit.stage === "proving" ? "active" : "done",
      },
      {
        title: copy.approveIn(approveWhere),
        status: approving ? copy.waitingYou : confirming ? upgradingCopy.done : undefined,
        state: approving ? "active" : confirming ? "done" : "pending",
      },
      { title: copy.confirmed, state: confirming ? "active" : "pending" },
    ]
    const banner: ProgressBanner | undefined = approving
      ? { tone: "warn", title: copy.waiting.title, body: copy.waiting.body(approveWhere) }
      : confirming
      ? { tone: "ok", ...upgradingCopy.safe }
      : { tone: "warn", ...copy.keepOpen }
    return (
      <ProgressScreen
        account={account}
        testId="cutover-wallet-withdrawing"
        percent={exit.stage === "proving" ? 20 : approving ? 38 : 72}
        caption={
          approving
            ? copy.waitingYou
            : exit.stage === "proving"
            ? copy.withdrawing
            : upgradingCopy.left(2)
        }
        title={copy.title}
        body={copy.approveBody(approveWhere)}
        banner={banner}
        header={{ label: copy.withdrawing, value: totalText }}
        steps={steps}
        footer={copy.approveFooter}
      />
    )
  }

  // The zk.money route, once confirmed.
  if (stage.kind === "private-done") {
    return (
      <WithdrawDoneScreen
        account={account}
        amount={usdAtomicFloor(stage.amount)}
        wallet="your wallet"
        address={shortL1Addr(stage.address)}
        txUrl={stage.hash ? l1TxUrl(stage.hash) : undefined}
        onBack={onDone}
      />
    )
  }
  if (stage.kind === "private") {
    const { phase, sentAt } = stage.progress
    const to = shortL1Addr(stage.address)
    const slow = phase === "confirming" && !!sentAt && now - sentAt > SLOW_AFTER_MS
    const sent = phase === "confirming" || phase === "done"
    const steps: Step[] = [
      {
        title: copy.proof,
        status: phase === "proving" ? upgradingCopy.inProgress(2) : upgradingCopy.done,
        state: phase === "proving" ? "active" : "done",
      },
      {
        title: copy.sendTo(to),
        status:
          phase === "sending"
            ? upgradingCopy.inProgress(2)
            : slow
            ? upgradingCopy.stillConfirming(Math.round((now - sentAt!) / 60_000))
            : sent
            ? upgradingCopy.done
            : undefined,
        state: phase === "sending" || slow ? "active" : sent ? "done" : "pending",
      },
      { title: copy.confirmed, state: phase === "confirming" && !slow ? "active" : "pending" },
    ]
    const banner: ProgressBanner = slow
      ? { tone: "warn", ...upgradingCopy.longer }
      : sent
      ? { tone: "ok", ...upgradingCopy.safe }
      : { tone: "warn", ...copy.keepOpen }
    return (
      <>
        <ProgressScreen
          account={account}
          testId="cutover-private-withdrawing"
          percent={phase === "proving" ? 1 : phase === "sending" ? 38 : 72}
          caption={
            phase === "proving"
              ? copy.withdrawing
              : slow
              ? upgradingCopy.longerRing
              : upgradingCopy.left(phase === "sending" ? 3 : 2)
          }
          title={copy.title}
          body={slow ? upgradingCopy.longerBody : sent ? copy.onItsWay(to) : copy.body}
          banner={banner}
          header={{ label: copy.withdrawing, value: totalText }}
          steps={steps}
          footer={slow ? upgradingCopy.longerFooter : upgradingCopy.footer}
        />
        {phase === "proving" && stage.beat && !stage.leaving && (
          <WorkingSheet
            beat={stage.beat}
            banner={copy.keepOpen}
            onCancel={
              stage.beat === "preparing" ? () => setStage({ ...stage, leaving: true }) : undefined
            }
          />
        )}
        {stage.leaving && (
          <LeaveSheet
            flow="withdrawal"
            onStay={() => setStage({ ...stage, leaving: false })}
            onStop={() => setStage({ kind: "choice" })}
          />
        )}
      </>
    )
  }

  const choice = (
    <WithdrawChoiceScreen
      account={account}
      balance={totalText}
      zkMoney={zkMoney}
      zkMoneyFee={ZK_MONEY_FEE_LABEL}
      zkMoneyReceive={usdAtomicFloor(total > ZK_MONEY_FEE ? total - ZK_MONEY_FEE : 0n)}
      walletFee={WALLET_FEE_LABEL}
      opensAt={opensAt}
      upgradeOpen={upgradeOpen}
      onBack={onBack}
      onContinue={continueFrom}
      onUpgrade={onUpgrade}
    />
  )
  return (
    <>
      {choice}
      {stage.kind === "destination" && (
        <DestinationSheet
          onClose={() => setStage({ kind: "choice" })}
          onContinue={(address) =>
            setStage({ kind: "review", route: "zk-money", address: getAddress(address) })
          }
        />
      )}
      {stage.kind === "review" && (stage.route === "zk-money" || exit.bridgeMode || !!walletTo) && (
        <ReviewSheet
          route={stage.route}
          wallet={stage.route === "wallet" ? walletName : undefined}
          address={stage.address}
          figures={{
            ...figures,
            fee: stage.route === "wallet" ? `~${WALLET_FEE_LABEL}` : `-${ZK_MONEY_FEE_LABEL}`,
            receive:
              stage.route === "wallet"
                ? totalText
                : usdAtomicFloor(total > ZK_MONEY_FEE ? total - ZK_MONEY_FEE : 0n),
          }}
          walletFee={`~${WALLET_FEE_LABEL}`}
          lowBalance={stage.route === "wallet" && lowForWallet}
          busy={!screening.cleared && !!(stage.address ?? walletTo)}
          onUpgrade={upgradeOpen ? onUpgrade : undefined}
          onConfirm={() =>
            void (stage.route === "wallet" ? confirmWallet() : confirmPrivate(stage.address!))
          }
          onClose={() => setStage({ kind: "choice" })}
        />
      )}
    </>
  )
}

/** The clock, ticking every `everyMs`; frozen at mount when 0. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!everyMs) return
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}
