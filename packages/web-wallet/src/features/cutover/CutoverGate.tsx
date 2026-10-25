/**
 * Routes the signed-in account to the cutover screens the Figma "Migration" page's Notes table
 * names (306:21092), in place of the dashboard: the maintenance page during the window, the
 * Choose page on a v6 launch, the upgrade as it runs, and how it stopped. Home and the other
 * routes render only when there is nothing of the cutover's to show.
 */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { provingProgress } from "@obsidion/proving-progress"
import { useBalance, useSavingsPosition } from "@obsidion/front-core"
import { usdAtomicFloor } from "../../ui/format"
import { BugReportModal } from "../../ui/FeedbackModals"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { FREEZE_AT, FREEZES, KEEPS_EXITS, WINDOW_ENDS } from "../../upgradeFreeze"
import { reloadPage } from "../../platform/storage/walletStorage"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useUpgradeStatus } from "../migration/migrationDialog"
import { useOldVersionHoldings } from "../migration/oldVersionBalance"
import { ChooseScreen } from "./ChooseScreen"
import { finishCopy, upgradingCopy } from "./cutoverCopy"
import { cutoverScreen, upgradeProgress, upgradeSteps, type CutoverInputs } from "./cutoverRoute"
import { setCutoverOwned, useUpgradeControls } from "./cutoverState"
import { UpgradeDoneScreen } from "./DoneScreen"
import { MaintenanceScreen } from "./MaintenanceScreen"
import { useNetworkReady } from "./networkReady"
import { useNotifyWhenReady } from "./notify"
import { ProgressScreen } from "./ProgressScreen"
import type { CutoverAccount } from "./parts"
import { ErrorSheet, LeaveSheet, MoveFundsSheet, WorkingSheet, type WorkingBeat } from "./sheets"
import { StoppedScreen } from "./StoppedScreen"
import { WithdrawFlow, WALLET_FEE_LABEL } from "./WithdrawFlow"

export const DESKTOP_APP_URL = "https://download.zk.money"

/** "13:00 UTC", when the web comes back. */
const WINDOW_ENDS_LABEL = `${new Date(WINDOW_ENDS).toISOString().slice(11, 16)} UTC`

type Overlay = "none" | "move" | "leave" | "withdraw" | "support"

export function CutoverGate({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const identity = loadWalletIdentity()
  const account: CutoverAccount = { tag: identity?.handle ?? "" }
  const status = useUpgradeStatus()
  const controls = useUpgradeControls()
  const networkReady = useNetworkReady()
  const notify = useNotifyWhenReady()
  const { walletAsset } = useBalance()
  const oldHoldings = useOldVersionHoldings()
  const savings = useSavingsPosition().position
  const now = useClock()
  const [overlay, setOverlay] = useState<Overlay>("none")
  const [beat, setBeat] = useState<WorkingBeat>("preparing")
  // Done is shown once, from the run this page watched end.
  const [doneShown, setDoneShown] = useState(false)
  const watched = useRef(false)

  const inputs: CutoverInputs = {
    freezes: FREEZES,
    desktop: KEEPS_EXITS,
    now,
    freezeAt: FREEZE_AT,
    windowEnds: WINDOW_ENDS,
    upgrade: status.state,
    record: controls.record,
    empty: oldHoldings.total === 0n && controls.moving === 0n && !oldHoldings.pending,
  }
  const screen = cutoverScreen(inputs)
  const owned = screen !== "home" || overlay !== "none" || doneShown
  useEffect(() => {
    setCutoverOwned(owned)
    return () => setCutoverOwned(false)
  }, [owned])

  // The run's passkey beat, for the working sheet.
  useEffect(() => {
    const onStart = () => setBeat("signing")
    const onEnd = () => setBeat("preparing")
    provingProgress.on("signing-start", onStart)
    provingProgress.on("signing-end", onEnd)
    return () => {
      provingProgress.off("signing-start", onStart)
      provingProgress.off("signing-end", onEnd)
    }
  }, [])

  // A run this page watched to its end shows Done before Home.
  useEffect(() => {
    if (screen === "upgrading") watched.current = true
    else if (watched.current && screen === "home" && controls.record?.phase === "done") {
      watched.current = false
      setDoneShown(true)
      notify.fire(upgradingCopy.title.replace("...", ""), "Your upgrade is complete.")
    }
  }, [screen, controls.record?.phase, notify])
  useEffect(() => {
    if (controls.error) setOverlay("none")
  }, [controls.error])
  // The web comes back on v6 at the window's end: the frozen build reloads into it.
  useEffect(() => {
    if (!FREEZES || KEEPS_EXITS || now < WINDOW_ENDS) return
    const timer = setTimeout(() => void reloadPage(), 60_000)
    return () => clearTimeout(timer)
  }, [now])

  // The v5 build shows what the wallet holds; the v6 build what the old version still holds.
  const spendable = FREEZES
    ? walletAsset?.balanceAtomic ?? 0n
    : controls.moving || oldHoldings.total
  const savingsHeld = FREEZES ? savings?.value ?? 0n : 0n
  const balances = {
    total: usdAtomicFloor(spendable + savingsHeld),
    spendable: usdAtomicFloor(spendable),
    savings: usdAtomicFloor(savingsHeld),
  }
  const upgradeOpen = !FREEZES && networkReady
  const start = () => {
    setOverlay("none")
    controls.start()
  }

  if (overlay === "withdraw") {
    return (
      <WithdrawFlow
        account={account}
        balances={{ spendable, savings: savingsHeld }}
        networkReady={upgradeOpen}
        upgradeOpen={upgradeOpen && screen !== "window"}
        opensAt={WINDOW_ENDS_LABEL}
        onBack={() => setOverlay("none")}
        onUpgrade={() => setOverlay("move")}
        onDone={() => {
          setOverlay("none")
          navigate("/")
        }}
      />
    )
  }

  if (screen === "maintenance") {
    return (
      <MaintenanceScreen
        account={account}
        balances={balances}
        startedAt={FREEZE_AT}
        endsAt={WINDOW_ENDS}
        now={now}
        notified={notify.armed}
        onNotify={notify.arm}
        onGetDesktopApp={() => window.open(DESKTOP_APP_URL, "_blank", "noopener")}
        walletFee={WALLET_FEE_LABEL}
      />
    )
  }

  if (doneShown) {
    return (
      <UpgradeDoneScreen
        account={account}
        total={usdAtomicFloor((walletAsset?.balanceAtomic ?? 0n) + (savings?.value ?? 0n))}
        spendable={usdAtomicFloor(walletAsset?.balanceAtomic ?? 0n)}
        savings={usdAtomicFloor(savings?.value ?? 0n)}
        onContinue={() => setDoneShown(false)}
      />
    )
  }

  if (screen === "window" || screen === "choose") {
    const waiting = screen === "window" || !networkReady
    return (
      <>
        <ChooseScreen
          account={account}
          balances={balances}
          waiting={waiting}
          until={WINDOW_ENDS_LABEL}
          onUpgrade={() => setOverlay("move")}
          onWithdraw={() => setOverlay("withdraw")}
        />
        {overlay === "move" && (
          <MoveFundsSheet figures={balances} onConfirm={start} onClose={() => setOverlay("none")} />
        )}
        {controls.error && overlay === "none" && (
          <ErrorSheet
            details={{
              what: controls.error.message,
              reference: controls.error.reference,
              time: new Date(controls.error.at).toLocaleString(undefined, {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              }),
            }}
            onRetry={start}
            onSupport={() => setOverlay("support")}
            onClose={() => setOverlay("none")}
          />
        )}
        {overlay === "support" && <BugReportModal onClose={() => setOverlay("none")} />}
      </>
    )
  }

  if (screen === "stopped") {
    return (
      <>
        <StoppedScreen
          account={account}
          balances={balances}
          onStartAgain={() => setOverlay("move")}
          onWithdraw={() => setOverlay("withdraw")}
        />
        {overlay === "move" && (
          <MoveFundsSheet figures={balances} onConfirm={start} onClose={() => setOverlay("none")} />
        )}
      </>
    )
  }

  if (screen === "finish") {
    return (
      <ProgressScreen
        account={account}
        testId="cutover-finish"
        title={finishCopy.title}
        body={finishCopy.body}
        banner={{ tone: "warn", ...finishCopy.banner }}
        header={{ label: upgradingCopy.moving, value: balances.total }}
        steps={upgradeSteps(1, 1)}
        action={{ label: finishCopy.resume, onClick: start, testId: "cutover-resume" }}
      />
    )
  }

  if (screen === "upgrading") {
    const record = controls.record
    const phase = status.state === "finishing" ? "arriving" : record?.phase
    const { percent, step, caption } = upgradeProgress(phase, record?.approvals)
    const sent = phase === "arriving" || phase === "done" || status.state === "finishing"
    const working = !controls.prepared && !sent && status.state === "running" && step === 0
    return (
      <>
        <ProgressScreen
          account={account}
          testId="cutover-upgrading"
          percent={percent}
          caption={caption}
          title={upgradingCopy.title}
          body={upgradingCopy.body}
          banner={
            sent
              ? { tone: "ok", ...upgradingCopy.safe }
              : { tone: "warn", ...upgradingCopy.keepOpen }
          }
          header={{ label: upgradingCopy.moving, value: balances.total }}
          steps={upgradeSteps(step)}
          footer={sent && !phone ? upgradingCopy.notify : upgradingCopy.footer}
          notify={
            sent && phone
              ? { label: upgradingCopy.notify, done: notify.armed, onClick: notify.arm }
              : undefined
          }
        />
        {working && overlay !== "leave" && (
          <WorkingSheet
            beat={beat}
            banner={upgradingCopy.keepOpen}
            onCancel={beat === "preparing" ? () => setOverlay("leave") : undefined}
          />
        )}
        {overlay === "leave" && (
          <LeaveSheet
            flow="upgrade"
            onStay={() => setOverlay("none")}
            onStop={() => {
              setOverlay("none")
              controls.cancel()
            }}
          />
        )}
      </>
    )
  }

  return <>{children}</>
}

/** The minute, for the window's countdown and the routing. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}
