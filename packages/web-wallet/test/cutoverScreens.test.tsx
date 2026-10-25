/** The cutover screens say what their Figma frames say. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { ChooseScreen } from "../src/features/cutover/ChooseScreen"
import { MaintenanceScreen } from "../src/features/cutover/MaintenanceScreen"
import { StoppedScreen } from "../src/features/cutover/StoppedScreen"
import { WithdrawChoiceScreen } from "../src/features/cutover/WithdrawChoiceScreen"
import {
  DestinationSheet,
  LeaveSheet,
  MoveFundsSheet,
  ReviewSheet,
} from "../src/features/cutover/sheets"

const account = { tag: "brave-otter-42" }
const balances = { total: "$3,371.12", spendable: "$2,871.12", savings: "$500.00" }
const T0 = Date.UTC(2026, 9, 26, 7, 30)
const T1 = Date.UTC(2026, 9, 26, 13)

let root: Root | undefined
function render(node: React.ReactNode) {
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<MemoryRouter>{node}</MemoryRouter>))
  return host
}
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ""
})

describe("M0 and M1", () => {
  it("shows the balance, the time left, and opens the withdraw-now sheet", () => {
    const host = render(
      <MaintenanceScreen
        account={account}
        balances={balances}
        startedAt={T0}
        endsAt={T1}
        now={T0 + 2 * 3_600_000}
        notified={false}
        onNotify={() => {}}
        onGetDesktopApp={() => {}}
        walletFee="$1.65"
      />,
    )
    expect(host.textContent).toContain("We're upgrading")
    expect(host.textContent).toContain("Your balance during the upgrade")
    expect(host.querySelector('[data-testid="cutover-remaining"]')?.textContent).toBe("03h30")
    expect(host.textContent).toContain("brave-otter-42")
    act(() =>
      (host.querySelector('[data-testid="cutover-need-funds"]') as HTMLButtonElement).click(),
    )
    expect(document.body.textContent).toContain("Withdraw funds during upgrade?")
    expect(document.body.textContent).toContain("The zk.money desktop app")
    expect(document.body.textContent).toContain("about $1.65 in ETH")
  })
})

describe("1 · Choose and D1", () => {
  it("offers the upgrade with its pills, and greys it while the network waits", () => {
    const upgrade = vi.fn()
    const host = render(
      <ChooseScreen
        account={account}
        balances={balances}
        onUpgrade={upgrade}
        onWithdraw={() => {}}
      />,
    )
    expect(host.textContent).toContain("Upgrade to keep using zk.money")
    expect(host.textContent).toContain("About 5 min")
    expect(host.textContent).toContain("Unclaimed paylinks have been refunded to your balance.")
    for (const pill of ["Faster deposits", "Faster withdrawals", "Higher limits"])
      expect(host.textContent).toContain(pill)
    act(() => (host.querySelector('[data-testid="cutover-upgrade"]') as HTMLButtonElement).click())
    expect(upgrade).toHaveBeenCalled()
    act(() => root?.unmount())
    const waiting = render(
      <ChooseScreen
        account={account}
        balances={balances}
        waiting
        until="13:00 UTC"
        onUpgrade={() => {}}
        onWithdraw={() => {}}
      />,
    )
    expect(waiting.textContent).toContain("Upgrading until 13:00 UTC")
    expect(waiting.textContent).toContain("Waiting for network")
    expect(
      (waiting.querySelector('[data-testid="cutover-upgrade"]') as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})

describe("W2, E1 and E3", () => {
  const props = {
    account,
    balance: "$3,371.12",
    zkMoneyFee: "$0.35",
    zkMoneyReceive: "$3,370.77",
    walletFee: "$1.65",
    opensAt: "13:00 UTC",
    onBack: () => {},
    onUpgrade: () => {},
  }
  it("defaults to zk.money when open and continues with the picked route", () => {
    const go = vi.fn()
    const host = render(
      <WithdrawChoiceScreen {...props} zkMoney="open" upgradeOpen onContinue={go} />,
    )
    expect(host.textContent).toContain("How should your funds leave?")
    expect(host.textContent).toContain("You receive $3,370.77 · fixed fee")
    expect(host.textContent).toContain("zk.money sends the transaction")
    act(() => (host.querySelector('[data-testid="cutover-continue"]') as HTMLButtonElement).click())
    expect(go).toHaveBeenCalledWith("zk-money")
    act(() =>
      (host.querySelector('[data-testid="cutover-route-wallet"]') as HTMLButtonElement).click(),
    )
    act(() => (host.querySelector('[data-testid="cutover-continue"]') as HTMLButtonElement).click())
    expect(go).toHaveBeenLastCalledWith("wallet")
  })
  it("greys zk.money while the network waits and under the fee", () => {
    const host = render(
      <WithdrawChoiceScreen
        {...props}
        zkMoney="waiting"
        upgradeOpen={false}
        onContinue={() => {}}
      />,
    )
    expect(host.textContent).toContain("Opens once v6 is live, about 13:00 UTC.")
    expect(host.textContent).toContain("Upgrade to new version is free")
    const zk = host.querySelector('[data-testid="cutover-route-zk-money"]') as HTMLButtonElement
    expect(zk.disabled).toBe(true)
    expect(
      (host.querySelector('[data-testid="cutover-upgrade-instead"]') as HTMLButtonElement).disabled,
    ).toBe(true)
    act(() => root?.unmount())
    const low = render(
      <WithdrawChoiceScreen
        {...props}
        balance="$0.20"
        zkMoney="low"
        upgradeOpen
        onContinue={() => {}}
      />,
    )
    expect(low.textContent).toContain("Your balance is $0.20. The $0.35 fee would use all of it.")
    expect(low.textContent).toContain("Fee $0.35 · balance $0.20")
  })
})

describe("the sheets", () => {
  it("W3 keeps Continue closed until the address is valid and ticked", () => {
    const go = vi.fn()
    render(<DestinationSheet onContinue={go} onClose={() => {}} />)
    const button = () =>
      document.querySelector('[data-testid="cutover-destination-continue"]') as HTMLButtonElement
    expect(button().disabled).toBe(true)
    const input = document.querySelector("input[type=text], input:not([type])") as HTMLInputElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(input, "0x12f4a9c3e7b2d8f10c4e5a6b7c8d9e0f1a2b39ab")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(document.body.textContent).toContain("Valid Ethereum address")
    expect(button().disabled).toBe(true)
    act(() =>
      (
        document.querySelector('[data-testid="cutover-address-checked"]') as HTMLInputElement
      ).click(),
    )
    expect(button().disabled).toBe(false)
    act(() => button().click())
    expect(go).toHaveBeenCalledWith("0x12f4a9c3e7b2d8f10c4e5a6b7c8d9e0f1a2b39ab")
  })
  it("2 · Sign lists what moves and the three steps", () => {
    render(<MoveFundsSheet figures={balances} onConfirm={() => {}} onClose={() => {}} />)
    const text = document.body.textContent ?? ""
    expect(text).toContain("Move your funds")
    expect(text).toContain("Use your passkey to transfer funds to the new zk.money. About 5 min.")
    expect(text).toContain("Confirm with passkey twice")
    expect(text).toContain("Upgrade completes")
  })
  it("E2 puts the free upgrade first when the fee is more than the balance", () => {
    const upgrade = vi.fn()
    render(
      <ReviewSheet
        route="wallet"
        wallet="Rabby"
        figures={{
          total: "$0.49",
          spendable: "$0.49",
          savings: "$0.00",
          fee: "~$1.65",
          receive: "$0.49",
        }}
        walletFee="~$1.65"
        lowBalance
        onUpgrade={upgrade}
        onConfirm={() => {}}
        onClose={() => {}}
      />,
    )
    const text = document.body.textContent ?? ""
    expect(text).toContain("The fee is more than your balance")
    expect(text).toContain("You pay ~$1.65 in ETH to receive $0.49. Upgrading moves it for free.")
    expect(text).toContain("Withdraw $0.49")
    act(() =>
      (
        document.querySelector('[data-testid="cutover-upgrade-instead"]') as HTMLButtonElement
      ).click(),
    )
    expect(upgrade).toHaveBeenCalled()
  })
  it("Leave offers staying first and stopping under it", () => {
    const stop = vi.fn()
    render(<LeaveSheet flow="withdrawal" onStay={() => {}} onStop={stop} />)
    expect(document.body.textContent).toContain("Cancel withdrawal?")
    expect(document.body.textContent).toContain("Stay and finish")
    const buttons = [...document.querySelectorAll("button")]
    act(() => buttons.find((b) => b.textContent?.includes("Cancel withdrawal"))!.click())
    expect(stop).toHaveBeenCalled()
  })
  it("S1 says nothing left", () => {
    const host = render(
      <StoppedScreen
        account={account}
        balances={balances}
        onStartAgain={() => {}}
        onWithdraw={() => {}}
      />,
    )
    expect(host.textContent).toContain("Your upgrade didn't finish")
    expect(host.textContent).toContain("Nothing left your wallet")
  })
})
