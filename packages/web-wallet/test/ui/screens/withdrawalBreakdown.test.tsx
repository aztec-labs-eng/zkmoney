/**
 * The amount breakdown in the withdrawal detail sheet. The hero already states the burn amount, so
 * what is pinned is the two rows that account for where it goes — the fee the portal takes out of it
 * and what reaches the recipient — and the records that get no breakdown at all: one written before
 * the fee was recorded, and one that released nothing.
 */
import { act } from "react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { Hex } from "viem"
import { parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { BackupAddCost, WithdrawalRecord } from "@obsidion/front-core"
import { costCopy } from "../../../src/features/backupPasskey/backupPasskeyCopy"
import copy from "../../../src/ui/screens/WithdrawalDetailModal.copy"
import { seedBootConfig } from "../../support/seedBootConfig"

const { WithdrawalDetailModal, withdrawalHeroAmount } = await import(
  "../../../src/ui/screens/WithdrawalDetailModal"
)

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const TIP = WITHDRAW_RELAYER_TIP.toString()

const record = (patch: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_1",
  recipient: `0x${"dd".repeat(20)}`,
  recipientProvenance: "saved-recipient",
  amount: "120",
  rawAmount: parseUnits("120", 18).toString(),
  relayerTip: TIP,
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "done",
  startTime: 1_700_000_000_000,
  endTime: 1_700_000_600_000,
  l2TxHash: `0x${"0a".repeat(32)}` as Hex,
  ...patch,
})

describe("WithdrawalDetailModal amount breakdown", () => {
  beforeAll(seedBootConfig)
  let container: HTMLDivElement
  let root: Root

  const rows = () =>
    Array.from(container.querySelectorAll(".ww-sheet__fact")).map((row) => [
      row.querySelector("span")?.textContent,
      row.querySelector("b, a")?.textContent?.replace(/\s+/g, " ").trim(),
    ])
  const labels = () => rows().map(([label]) => label)

  const show = async (r: WithdrawalRecord) => {
    await act(async () => {
      root.render(<WithdrawalDetailModal record={r} amount="-$120" onClose={vi.fn()} />)
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("accounts for where the burn amount goes: fee off the sent figure, net at the foot", async () => {
    await show(record())

    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Sent", "120 DAI"],
        ["Fee", "-$0.10"],
        [copy.recipientReceived, "119.9 DAI"],
      ]),
    )
    expect(labels().indexOf("Fee")).toBeLessThan(labels().indexOf(copy.recipientReceived))
    expect(labels().indexOf(copy.recipientReceived)).toBe(labels().length - 1)
  })

  it("renders a 6-decimal token's amounts in its own decimals and symbol", async () => {
    await show(
      record({
        amount: "120",
        rawAmount: parseUnits("120", 6).toString(),
        relayerTip: parseUnits("0.1", 6).toString(),
        tokenSymbol: "USDC",
        tokenDecimals: 6,
      }),
    )
    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Sent", "120 USDC"],
        ["Fee", "-$0.10"],
        [copy.recipientReceived, "119.9 USDC"],
      ]),
    )
  })

  // A migration's recipient is the new balance, which also pays the arrival's fee on the way in.
  it("prices a migration down to what the new balance receives", async () => {
    await show(
      record({
        intent: "migration",
        recipientAlias: "Your balance on the new version",
        arrivalFee: parseUnits("0.3", 18).toString(),
      }),
    )
    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Sent", "120 DAI"],
        ["Old version fee", "-$0.10"],
        ["New version fee", "-$0.30"],
        ["You'll receive", "~$119.60"],
      ]),
    )
    expect(labels()).not.toContain(copy.recipientReceived)
    expect(labels()).not.toContain("Fee")
  })

  it("gives a migration with an unknown arrival fee no breakdown", async () => {
    await show(record({ intent: "migration" }))
    expect(labels()).not.toContain("You'll receive")
    expect(labels()).not.toContain(copy.recipientReceived)
  })

  it("shows the breakdown while the burn is still being confirmed: the fee is fixed at the seed", async () => {
    await show(record({ phase: "submitting", l2TxHash: undefined, blockNumber: undefined }))

    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Fee", "-$0.10"],
        [copy.recipientReceives, "119.9 DAI"],
      ]),
    )
  })

  it("shows no breakdown for a record written without the fee", async () => {
    await show(record({ relayerTip: undefined }))

    expect(labels()).not.toContain("Fee")
    expect(labels()).not.toContain(copy.recipientReceived)
    expect(labels()).toContain("To")
  })

  it("shows no breakdown for a failed withdrawal, which released nothing", async () => {
    await show(record({ phase: "failed", failure: { code: "withdrawal.reorged" } }))

    expect(labels()).not.toContain(copy.recipientReceives)
  })

  it("shows no breakdown when the fee takes the whole amount", async () => {
    await show(record({ amount: "0.1", rawAmount: TIP }))

    expect(labels()).not.toContain(copy.recipientReceived)
  })

  // 100.25 gross − (0.1 tip + 0.15 relayer tip) = 100 swapped at the quoted 0.5 ETH → rate 0.005.
  const swapPatch: Partial<WithdrawalRecord> = {
    amount: "100.25",
    rawAmount: parseUnits("100.25", 18).toString(),
    swapOutput: "ETH",
    swapEscrow: `0x${"ee".repeat(20)}`,
    swapRelayerTip: parseUnits("0.15", 18).toString(),
    swapEstimatedOut: parseUnits("0.5", 18).toString(),
    swapOutputDecimals: 18,
  }

  it("renders a swap withdrawal: the burn sent, rate, all-in fee, the output at the foot", async () => {
    await show(record(swapPatch))

    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Token", "DAI → ETH"],
        ["Sent", "100.25 DAI"],
        ["Exchange rate", "$1 = 0.005"],
        ["Fee", "-$0.25"],
        [copy.recipientReceived, "0.5 ETH"],
      ]),
    )
    expect(labels().indexOf(copy.recipientReceived)).toBe(labels().length - 1)
  })

  it("claims no output figure for a swap record without a quote", async () => {
    await show(record({ ...swapPatch, swapEstimatedOut: undefined, swapOutputDecimals: undefined }))

    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Token", "DAI → ETH"],
        ["Sent", "100.25 DAI"],
        ["Fee", "-$0.25"],
      ]),
    )
    expect(labels()).not.toContain("Exchange rate")
    expect(labels()).not.toContain(copy.recipientReceived)
  })

  // 100.25 gross − (0.1 tip + 0.15 escrow tip + 0.5 Across fee) = 99.5 bridged.
  const bridgePatch: Partial<WithdrawalRecord> = {
    amount: "100.25",
    rawAmount: parseUnits("100.25", 18).toString(),
    swapOutput: "USDC",
    swapEscrow: `0x${"ee".repeat(20)}`,
    bridgeOut: {
      chainId: 8453,
      chainName: "Base",
      minReceived: parseUnits("99", 6).toString(),
      acrossFee: parseUnits("0.5", 6).toString(),
      nonce: `0x${"01".repeat(32)}`,
      recoveryCommitment: `0x${"02".repeat(32)}`,
      relayerTip: parseUnits("0.15", 18).toString(),
    },
  }

  it("names a bridge-out's chain and its minimum until the fill is read, then what it paid", async () => {
    await show(record({ ...bridgePatch, phase: "bridging" }))
    expect(rows()).toEqual(
      expect.arrayContaining([
        ["Network", "Base"],
        ["Sent", "100.25 DAI"],
        ["Fee", "-$0.75"],
        [copy.minimumReceived, "99 USDC"],
      ]),
    )

    const bridgeOut = { ...bridgePatch.bridgeOut!, filledAmount: parseUnits("99.4", 6).toString() }
    await show(record({ ...bridgePatch, bridgeOut }))
    expect(rows()).toEqual(expect.arrayContaining([[copy.recipientReceived, "99.4 USDC"]]))
    expect(labels()).not.toContain(copy.minimumReceived)
  })

  it("prices a backup passkey add at its cost once the leftover is back, and shows each part", async () => {
    const cost: BackupAddCost = {
      withdrawalFeeDisplay: "0.2",
      accountChangeFeeDisplay: "0.5",
      returnedDisplay: "0.6",
      costDisplay: "0.7",
    }
    const funding = record({
      intent: "backup",
      amount: "1.3",
      rawAmount: parseUnits("1.3", 18).toString(),
    })
    await act(async () => {
      root.render(
        <WithdrawalDetailModal
          record={funding}
          amount={withdrawalHeroAmount(funding, cost)}
          cost={cost}
          onClose={vi.fn()}
        />,
      )
    })
    expect(rows()).toEqual(
      expect.arrayContaining([
        [costCopy.sent, "$1.30"],
        [costCopy.withdrawalFee, "-$0.20"],
        [costCopy.accountChangeFee, "-$0.50"],
        [costCopy.returned, "$0.60"],
      ]),
    )
    expect(labels().at(-1)).toBe(costCopy.returned)
    expect(withdrawalHeroAmount(funding, cost)).toBe("-$0.70")
    expect(withdrawalHeroAmount(funding)).toBe("-$1.30")
  })

  it("leads swap, migration, and direct withdrawal heroes with dollars", () => {
    expect(withdrawalHeroAmount(record(swapPatch))).toBe("-$100.25")
    expect(withdrawalHeroAmount(record({ intent: "migration" }))).toBe("-$120")
    expect(withdrawalHeroAmount(record())).toBe("-$120")
  })
})
