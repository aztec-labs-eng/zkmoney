/**
 * Dev only: every cutover screen with fixture figures, picked by `?screen=`, so the Figma frames
 * can be checked at phone and desktop widths without a sandbox. Not part of the wallet bundle.
 */
import { StrictMode, useState, type ReactElement } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { ZkMoneyRoot } from "@obsidion/web-ds"
import "../../../../design-system/src/styles/styles.css"
import "../../../../design-system/src/styles/cards-modals.css"
import "../../ui/shell.css"
import { ChooseScreen } from "../../features/cutover/ChooseScreen"
import { finishCopy, upgradingCopy, withdrawingCopy } from "../../features/cutover/cutoverCopy"
import { UpgradeDoneScreen, WithdrawDoneScreen } from "../../features/cutover/DoneScreen"
import { MaintenanceScreen } from "../../features/cutover/MaintenanceScreen"
import { ProgressScreen } from "../../features/cutover/ProgressScreen"
import {
  DestinationSheet,
  ErrorSheet,
  LeaveSheet,
  MoveFundsSheet,
  ReviewSheet,
  WorkingSheet,
} from "../../features/cutover/sheets"
import { StoppedScreen } from "../../features/cutover/StoppedScreen"
import { WithdrawChoiceScreen } from "../../features/cutover/WithdrawChoiceScreen"

const account = { tag: "brave-otter-42" }
const balances = { total: "$3,371.12", spendable: "$2,871.12", savings: "$500.00" }
const small = { total: "$0.49", spendable: "$0.49", savings: "$0.00" }
const noop = () => {}
const addr = "0x12f4…39ab"
const T0 = Date.UTC(2026, 9, 26, 7, 30)
const T1 = Date.UTC(2026, 9, 26, 13)

const upgradeSteps = (step: number, failed?: number) =>
  upgradingCopy.steps.map((title, i) => ({
    title,
    state: (i < step ? "done" : i === step ? "active" : "pending") as "done" | "active" | "pending",
    failed: failed === i,
    status:
      failed === i
        ? upgradingCopy.didNotComplete
        : i < step
        ? upgradingCopy.done
        : i === step
        ? upgradingCopy.inProgress(2)
        : undefined,
  }))

const choose = (
  <ChooseScreen account={account} balances={balances} onUpgrade={noop} onWithdraw={noop} />
)

const SCREENS: Record<string, () => ReactElement> = {
  "m0": () => (
    <MaintenanceScreen
      account={account}
      balances={balances}
      startedAt={T0}
      endsAt={T1}
      now={T0 + 0.31 * (T1 - T0)}
      notified={false}
      onNotify={noop}
      onGetDesktopApp={noop}
      walletFee="$1.65"
    />
  ),
  "choose": () => choose,
  "d1": () => (
    <ChooseScreen
      account={account}
      balances={balances}
      waiting
      until="13:00 UTC"
      onUpgrade={noop}
      onWithdraw={noop}
    />
  ),
  "sign": () => (
    <>
      {choose}
      <MoveFundsSheet figures={balances} onConfirm={noop} onClose={noop} />
    </>
  ),
  "proving": () => (
    <>
      <ProgressScreen
        account={account}
        percent={1}
        caption={upgradingCopy.withdrawing}
        title={upgradingCopy.title}
        body={upgradingCopy.body}
        banner={{ tone: "warn", ...upgradingCopy.keepOpen }}
        header={{ label: upgradingCopy.moving, value: balances.total }}
        steps={upgradeSteps(0)}
        footer={upgradingCopy.footer}
      />
      <WorkingSheet beat="preparing" banner={upgradingCopy.keepOpen} onCancel={noop} />
    </>
  ),
  "proving-passkey": () => (
    <>
      <ProgressScreen
        account={account}
        percent={3}
        caption={upgradingCopy.withdrawing}
        title={upgradingCopy.title}
        body={upgradingCopy.body}
        banner={{ tone: "warn", ...upgradingCopy.keepOpen }}
        header={{ label: upgradingCopy.moving, value: balances.total }}
        steps={upgradeSteps(0)}
        footer={upgradingCopy.footer}
      />
      <WorkingSheet beat="signing" banner={upgradingCopy.keepOpen} />
    </>
  ),
  "preparing-38": () => (
    <ProgressScreen
      account={account}
      percent={38}
      caption={upgradingCopy.left(3)}
      title={upgradingCopy.title}
      body={upgradingCopy.body}
      banner={{ tone: "warn", ...upgradingCopy.keepOpen }}
      header={{ label: upgradingCopy.moving, value: balances.total }}
      steps={upgradeSteps(1)}
      footer={upgradingCopy.footer}
    />
  ),
  "preparing-70": () => (
    <ProgressScreen
      account={account}
      percent={70}
      caption={upgradingCopy.left(2)}
      title={upgradingCopy.title}
      body={upgradingCopy.body}
      banner={{ tone: "ok", ...upgradingCopy.safe }}
      header={{ label: upgradingCopy.moving, value: balances.total }}
      steps={upgradeSteps(1)}
      notify={{ label: upgradingCopy.notify, done: false, onClick: noop }}
    />
  ),
  "leave": () => (
    <>
      {SCREENS["preparing-38"]!()}
      <LeaveSheet flow="upgrade" onStay={noop} onStop={noop} />
    </>
  ),
  "done": () => (
    <UpgradeDoneScreen
      account={account}
      total={balances.total}
      spendable={balances.spendable}
      savings={balances.savings}
      onContinue={noop}
    />
  ),
  "w2": () => (
    <WithdrawChoiceScreen
      account={account}
      balance={balances.total}
      zkMoney="open"
      zkMoneyFee="$0.35"
      zkMoneyReceive="$3,370.77"
      walletFee="$1.65"
      opensAt="13:00 UTC"
      upgradeOpen
      onBack={noop}
      onContinue={noop}
      onUpgrade={noop}
    />
  ),
  "e1": () => (
    <WithdrawChoiceScreen
      account={account}
      balance={balances.total}
      zkMoney="waiting"
      zkMoneyFee="$0.35"
      zkMoneyReceive="$3,370.77"
      walletFee="$1.65"
      opensAt="13:00 UTC"
      upgradeOpen={false}
      onBack={noop}
      onContinue={noop}
      onUpgrade={noop}
    />
  ),
  "e3": () => (
    <WithdrawChoiceScreen
      account={account}
      balance="$0.20"
      zkMoney="low"
      zkMoneyFee="$0.35"
      zkMoneyReceive="$0.00"
      walletFee="$1.65"
      opensAt="13:00 UTC"
      upgradeOpen
      onBack={noop}
      onContinue={noop}
      onUpgrade={noop}
    />
  ),
  "w3": () => (
    <>
      {choose}
      <DestinationSheet onContinue={noop} onClose={noop} />
    </>
  ),
  "w4": () => (
    <>
      {choose}
      <ReviewSheet
        route="zk-money"
        address="0x12f4a9c3e7b2d8f10c4e5a6b7c8d9e0f1a2b39ab"
        figures={{ ...balances, fee: "-$0.35", receive: "$3,370.77" }}
        onConfirm={noop}
        onClose={noop}
      />
    </>
  ),
  "w6": () => (
    <ProgressScreen
      account={account}
      percent={38}
      caption={upgradingCopy.left(3)}
      title={withdrawingCopy.title}
      body={withdrawingCopy.body}
      banner={{ tone: "warn", ...withdrawingCopy.keepOpen }}
      header={{ label: withdrawingCopy.withdrawing, value: balances.total }}
      steps={[
        { title: withdrawingCopy.proof, status: upgradingCopy.done, state: "done" },
        {
          title: withdrawingCopy.sendTo(addr),
          status: upgradingCopy.inProgress(2),
          state: "active",
        },
        { title: withdrawingCopy.confirmed, state: "pending" },
      ]}
      footer={upgradingCopy.footer}
    />
  ),
  "w6b": () => (
    <>
      {SCREENS.w6!()}
      <LeaveSheet flow="withdrawal" onStay={noop} onStop={noop} />
    </>
  ),
  "w7": () => (
    <ProgressScreen
      account={account}
      percent={72}
      caption={upgradingCopy.left(2)}
      title={withdrawingCopy.title}
      body={withdrawingCopy.onItsWay(addr)}
      banner={{ tone: "ok", ...upgradingCopy.safe }}
      header={{ label: withdrawingCopy.withdrawing, value: balances.total }}
      steps={[
        { title: withdrawingCopy.proof, status: upgradingCopy.done, state: "done" },
        {
          title: withdrawingCopy.sendTo(addr),
          status: upgradingCopy.inProgress(2),
          state: "active",
        },
        { title: withdrawingCopy.confirmed, state: "pending" },
      ]}
      notify={{ label: upgradingCopy.notify, done: false, onClick: noop }}
    />
  ),
  "w7b": () => (
    <ProgressScreen
      account={account}
      percent={72}
      caption={upgradingCopy.longerRing}
      title={withdrawingCopy.title}
      body={upgradingCopy.longerBody}
      banner={{ tone: "warn", ...upgradingCopy.longer }}
      header={{ label: withdrawingCopy.withdrawing, value: balances.total }}
      steps={[
        { title: withdrawingCopy.proof, status: upgradingCopy.done, state: "done" },
        {
          title: withdrawingCopy.sendTo(addr),
          status: upgradingCopy.stillConfirming(12),
          state: "active",
        },
        { title: withdrawingCopy.confirmed, state: "pending" },
      ]}
      footer={upgradingCopy.longerFooter}
    />
  ),
  "w8": () => (
    <WithdrawDoneScreen
      account={account}
      amount={balances.total}
      wallet="Rabby"
      address={addr}
      txUrl="#"
      onBack={noop}
    />
  ),
  "f1-review": () => (
    <>
      {choose}
      <ReviewSheet
        route="wallet"
        wallet="Rabby"
        figures={{ ...balances, fee: "~$1.65", receive: balances.total }}
        walletFee="~$1.65"
        onConfirm={noop}
        onClose={noop}
      />
    </>
  ),
  "f1-approve": () => (
    <ProgressScreen
      account={account}
      percent={38}
      caption={withdrawingCopy.waitingYou}
      title={withdrawingCopy.title}
      body={withdrawingCopy.approveBody("Rabby")}
      banner={{
        tone: "warn",
        title: withdrawingCopy.waiting.title,
        body: withdrawingCopy.waiting.body("Rabby"),
      }}
      header={{ label: withdrawingCopy.withdrawing, value: balances.total }}
      steps={[
        { title: withdrawingCopy.proof, status: upgradingCopy.done, state: "done" },
        {
          title: withdrawingCopy.approveIn("Rabby"),
          status: withdrawingCopy.waitingYou,
          state: "active",
        },
        { title: withdrawingCopy.confirmed, state: "pending" },
      ]}
      footer={withdrawingCopy.approveFooter}
    />
  ),
  "s1": () => (
    <StoppedScreen account={account} balances={balances} onStartAgain={noop} onWithdraw={noop} />
  ),
  "s2": () => (
    <ProgressScreen
      account={account}
      title={finishCopy.title}
      body={finishCopy.body}
      banner={{ tone: "warn", ...finishCopy.banner }}
      header={{ label: upgradingCopy.moving, value: balances.total }}
      steps={upgradeSteps(1, 1)}
      action={{ label: finishCopy.resume, onClick: noop }}
    />
  ),
  "s3": () => (
    <>
      {choose}
      <ErrorSheet
        details={{
          what: "Proof could not be created",
          reference: "UPG-1042",
          time: "26 Oct, 14:12",
        }}
        onRetry={noop}
        onSupport={noop}
        onClose={noop}
      />
    </>
  ),
  "e2": () => (
    <>
      <ChooseScreen account={account} balances={small} onUpgrade={noop} onWithdraw={noop} />
      <ReviewSheet
        route="wallet"
        wallet="Rabby"
        figures={{ ...small, fee: "~$1.65", receive: small.total }}
        walletFee="~$1.65"
        lowBalance
        onUpgrade={noop}
        onConfirm={noop}
        onClose={noop}
      />
    </>
  ),
}

function Gallery() {
  const [screen, setScreen] = useState(
    () => new URLSearchParams(location.search).get("screen") ?? "m0",
  )
  const pick = (next: string) => {
    setScreen(next)
    history.replaceState(null, "", `?screen=${next}`)
  }
  const render = SCREENS[screen] ?? SCREENS.m0!
  return (
    <>
      <select
        value={screen}
        onChange={(e) => pick(e.target.value)}
        style={{ position: "fixed", top: 4, left: 4, zIndex: 1000, opacity: 0.6 }}
        aria-label="Screen"
      >
        {Object.keys(SCREENS).map((key) => (
          <option key={key}>{key}</option>
        ))}
      </select>
      {render()}
    </>
  )
}

// `?flat=1`: sheets open outside the top layer, which headless screenshots leave out.
if (new URLSearchParams(location.search).get("flat")) {
  HTMLDialogElement.prototype.showModal = function () {
    this.show()
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MemoryRouter>
      <ZkMoneyRoot>
        <Gallery />
      </ZkMoneyRoot>
    </MemoryRouter>
  </StrictMode>,
)
