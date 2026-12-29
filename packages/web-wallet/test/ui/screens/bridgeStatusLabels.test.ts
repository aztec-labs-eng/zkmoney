/**
 * The status a bridge record shows on its feed row and in its detail modal. A deposit's row and
 * sheet read one word per phase, and every word the row names draws a badge; the withdrawal legs
 * that wait on the same thing read one state.
 */
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import {
  upgradeRunsOf,
  type ActivityItem,
  type SIPADepositPhase,
  type SipaDeposit,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { DEPOSIT_PHASE_COPY } from "@obsidion/wallet-features/depositPhase"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/wallet-features/withdraw/withdrawalPhase"
import {
  depositAttribution,
  depositGrossFigure,
  depositHeadline,
  depositRowAmount,
  depositRowStatusLabel,
  upgradeRowStatusLabel,
} from "../../../src/ui/parts/activityView"
import { depositStatus } from "../../../src/ui/parts/DepositDetailModal/DepositDetailModal"
import { backupFeeStatus, backupHoldLine, backupNote } from "../../../src/ui/parts/backupFee"
import { fmt } from "../../../src/lib/fmt"
import rowCopy from "../../../src/ui/parts/ActivityRow.copy"
import modalCopy from "@obsidion/wallet-features/withdraw/WithdrawalDetailModal.copy"
import { statusBadgeStyle } from "@obsidion/web-ds"

const WITHDRAWAL_PHASE_LABEL = Object.fromEntries(
  Object.entries(WITHDRAWAL_PHASE_COPY).map(([phase, copy]) => [phase, copy.pill]),
) as Record<keyof typeof WITHDRAWAL_PHASE_COPY, string | undefined>

const SWEEP_TX = `0x${"5e".repeat(32)}` as Hex

const deposit = (phase: SIPADepositPhase, sweepTxHash?: Hex): SipaDeposit =>
  ({
    sipaAddress: `0x${"11".repeat(20)}`,
    recipientL2Address: `0x${"0a".repeat(32)}`,
    messageSecret: "0x01",
    recipientHash: "0x02",
    recoveryAddress: `0x${"bb".repeat(20)}`,
    l1ChainId: 11155111,
    amountAtomic: "18000000000000000000",
    tokenSymbol: "DAI",
    phase,
    startTime: 1,
    sweepTxHash,
  } as SipaDeposit)

const DEPOSIT_PHASES: SIPADepositPhase[] = [
  "resolved",
  "funding",
  "funded",
  "broadcast",
  "sweeping",
  "pendingClaim",
  "claimed",
  "recovered",
  "recoverable",
  "failed",
]

describe("depositStatus", () => {
  it("keeps every in-flight phase on the pending badge", () => {
    for (const phase of [
      "resolved",
      "funding",
      "funded",
      "broadcast",
      "sweeping",
      "pendingClaim",
    ] as const) {
      expect(depositStatus(deposit(phase)).badge, phase).toBe("pending")
    }
    expect(depositStatus(deposit("sweeping", SWEEP_TX)).badge).toBe("pending")
  })

  it("reads Waiting for deposit, Arriving, Updating balance, then Completed", () => {
    expect(depositStatus(deposit("resolved")).label).toBe(DEPOSIT_PHASE_COPY.resolved.status)
    expect(depositStatus({ ...deposit("broadcast"), amountAtomic: "0" }).label).toBe(
      DEPOSIT_PHASE_COPY.resolved.status,
    )
    for (const phase of ["funding", "funded", "broadcast", "sweeping"] as const) {
      expect(depositStatus(deposit(phase)).label, phase).toBe("Arriving")
    }
    expect(depositStatus(deposit("sweeping", SWEEP_TX)).label).toBe("Arriving")
    expect(depositStatus(deposit("sweeping"), "unknown").label).toBe(rowCopy.status.inProgress)
    expect(depositStatus(deposit("pendingClaim")).label).toBe(
      DEPOSIT_PHASE_COPY.pendingClaim.status,
    )
    expect(depositStatus(deposit("claimed")).label).toBe("Completed")
  })
})

describe("depositRowAmount", () => {
  it("reads what landed for a registration, its tag price and fee taken", () => {
    const E16 = 10n ** 16n
    const registered = {
      ...deposit("claimed"),
      netAmount: (75n * E16).toString(),
      fee: (425n * E16).toString(),
    }
    expect(depositRowAmount(registered, false)).toBe("+$0.75")
  })

  it("reads an investing asset's deposit in the asset's units, never as dollars", () => {
    const E14 = 10n ** 14n
    const swept = { ...deposit("claimed"), netAmount: (4999n * E14).toString(), fee: `${E14}` }
    const waiting = { ...deposit("funded"), amountAtomic: (5000n * E14).toString() }
    const short = { ...swept, netAmount: (499_996n * 10n ** 12n).toString() }

    expect(depositRowAmount(swept, false, 18, "ETH")).toBe("+0.4999 ETH") // debt-check-ignore: a figure, not copy
    expect(depositRowAmount(waiting, false, 18, "ETH")).toBe("0.5 ETH") // debt-check-ignore: a figure, not copy
    // Floored, never rounded up to more than arrived.
    expect(depositRowAmount(short, false, 18, "ETH")).toBe("+0.49999 ETH") // debt-check-ignore: a figure, not copy
    expect(depositGrossFigure(swept, "full", 18, "ETH")).toBe("0.5 ETH") // debt-check-ignore: a figure, not copy
  })
})

describe("depositRowStatusLabel", () => {
  it("leads with the recovery a deposit needs, over where it sits", () => {
    expect(depositRowStatusLabel(deposit("recoverable"))).toBe("Needs recovery")
  })

  it("names where a deposit still moving is, with a badge the row draws", () => {
    expect(depositRowStatusLabel(deposit("resolved"))).toBe(DEPOSIT_PHASE_COPY.resolved.pill)
    expect(depositRowStatusLabel(deposit("broadcast"))).toBe("Arriving")
    expect(depositRowStatusLabel(deposit("sweeping"))).toBe("Arriving")
    expect(depositRowStatusLabel(deposit("sweeping"), "unknown")).toBe(rowCopy.status.inProgress)
    expect(depositRowStatusLabel(deposit("pendingClaim"))).toBe(
      DEPOSIT_PHASE_COPY.pendingClaim.pill,
    )
    for (const phase of DEPOSIT_PHASES) {
      const label = depositRowStatusLabel(deposit(phase))
      if (label) expect(statusBadgeStyle(label), phase).toBeDefined()
    }
  })

  it("names each settled phase that never credited, and badges the one that did with nothing", () => {
    expect(depositRowStatusLabel(deposit("claimed"))).toBeUndefined()
    expect(depositRowStatusLabel(deposit("recovered"))).toBe("Recovered")
    expect(depositRowStatusLabel(deposit("failed"))).toBe("Deposit failed")
  })

  it("never contradicts the sheet: a badged phase reads the same word in both", () => {
    for (const phase of DEPOSIT_PHASES) {
      const row = depositRowStatusLabel(deposit(phase))
      if (!row) continue
      expect(depositStatus(deposit(phase)).label, phase).toBe(row)
    }
  })
})

describe("WITHDRAWAL_PHASE_LABEL", () => {
  it("shows one state from the burn to the payout, with a badge the row draws", () => {
    const releasing = ["l2_mined", "awaiting_proven", "finalizing_l1"] as const
    expect(releasing.map((phase) => WITHDRAWAL_PHASE_LABEL[phase])).toEqual([
      "Releasing",
      "Releasing",
      "Releasing",
    ])
    for (const phase of releasing) {
      expect(statusBadgeStyle(WITHDRAWAL_PHASE_LABEL[phase]!), phase).toBe("pending")
    }
  })

  it("separates the unmined burn, the failure, and the released withdrawal that shows nothing", () => {
    expect(WITHDRAWAL_PHASE_LABEL.done).toBeUndefined()
    expect(WITHDRAWAL_PHASE_LABEL.submitting).toBe("Pending")
    expect(WITHDRAWAL_PHASE_LABEL.failed).toBe("Failed")
  })
})

describe("backupFeeStatus", () => {
  const record = (phase: WithdrawalRecord["phase"]) => ({ phase })
  const badge = (status: Parameters<typeof backupFeeStatus>[0]) =>
    statusBadgeStyle(backupFeeStatus(status) ?? "")

  it("badges a backup passkey fee in progress while it is paid or its add runs", () => {
    expect(badge({ record: record("l2_mined") })).toBe("pending")
    expect(badge({ record: record("done"), running: true })).toBe("pending")
  })

  it("shows nothing once the add ran, or once a landed payment's add is out of sight", () => {
    expect(backupFeeStatus({ record: record("done"), added: true, running: true })).toBeUndefined()
    expect(backupFeeStatus({ record: record("done") })).toBeUndefined()
  })

  it("badges a failed payment and a stopped add's recovery", () => {
    expect(badge({ record: record("failed") })).toBe("failed")
    expect(badge({ record: record("done"), recovery: { state: "held" } })).toBeDefined()
  })
})

describe("a backup passkey fee's hold", () => {
  const E16 = 10n ** 16n
  const record = { phase: "l2_mined", tokenDecimals: 18 } as const

  it.each([
    {
      held: "$1.40 held",
      hold: 140n * E16,
      returned: false,
      line: fmt(rowCopy.hold.held, { amount: "$1.40" }),
      note: fmt(modalCopy.backup.heldNote, { amount: "$1.40" }),
    },
    {
      held: "$1.40 returned",
      hold: 140n * E16,
      returned: true,
      line: fmt(rowCopy.hold.returned, { amount: "$1.40" }),
      note: undefined,
    },
    {
      held: "one unit held",
      hold: 1n,
      returned: false,
      line: undefined,
      note: modalCopy.backup.adding,
    },
    { held: "one unit returned", hold: 1n, returned: true, line: undefined, note: undefined },
  ])(
    "names a hold on the row and the sheet only from a cent: $held",
    ({ hold, returned, line, note }) => {
      const fee = { amount: 70n * E16, hold, returned }
      expect(backupHoldLine(fee, 18)).toBe(line)
      expect(backupNote({ record, fee, running: true, exit: false })).toBe(note)
    },
  )
})

describe("upgradeRowStatusLabel", () => {
  const batch = (state: "sent" | "received"): ActivityItem =>
    ({
      kind: "upgrade.batch",
      batch: {
        run: "run",
        id: "remaining-0",
        recipient: "0xr",
        amount: "1",
        state,
        approved: true,
        startTime: 1,
      },
    } as ActivityItem)

  it("badges each step an unsettled upgrade shows", () => {
    for (const state of ["sent", "received"] as const) {
      const label = upgradeRowStatusLabel(upgradeRunsOf([batch(state)])[0]!)
      expect(label, state).toBeDefined()
      expect(statusBadgeStyle(label!), state).toBeDefined()
    }
  })
})

describe("a deposit's detail headline and gross", () => {
  const FUNDER = `0x${"f0".repeat(20)}` as Hex
  const WALLET = `0x${"a1".repeat(20)}` as Hex
  const FUNDING_TX = `0x${"e6".repeat(32)}` as Hex

  it("prefers the transfer's sender over the connected wallet, and names the wallet", () => {
    const sent: SipaDeposit = {
      ...deposit("funded"),
      walletName: " Rainbow ",
      walletAddress: WALLET,
      funding: "plain",
    }
    expect(depositHeadline(sent, true)).toEqual({ title: "Rainbow", address: WALLET })
    expect(
      depositHeadline({ ...sent, walletName: "  ", fundingFromAddress: FUNDER }, true),
    ).toEqual({ title: undefined, address: FUNDER })
  })

  it("names no funder while the funding is unread, or for a bridge fill's relayer", () => {
    const paid: SipaDeposit = { ...deposit("funded"), fundingFromAddress: FUNDER }
    expect(depositAttribution(paid, true).funder).toBeUndefined()
    expect(depositAttribution({ ...paid, funding: "bridge" }, true).funder).toBeUndefined()
    // Nothing reads a funding where the profile names no bridge: the sender shows as it is.
    expect(depositAttribution(paid, false).funder).toBe(FUNDER)
    expect(depositAttribution({ ...paid, intent: "registration" }, true).funder).toBe(FUNDER)
  })

  it("takes a direct migration deposit's portal deposit as its funding tx", () => {
    const direct: SipaDeposit = {
      ...deposit("claimed", SWEEP_TX),
      direct: { recipientCommitment: `0x${"c0".repeat(32)}` },
    }
    expect(depositAttribution(direct, true).fundingTxHash).toBe(SWEEP_TX)
    expect(depositAttribution({ ...direct, fundingTxHash: FUNDING_TX }, true).fundingTxHash).toBe(
      FUNDING_TX,
    )
    expect(depositAttribution(deposit("claimed", SWEEP_TX), true).fundingTxHash).toBeUndefined()
  })

  it("shows a stable in dollars and ETH in ETH, trimmed only on a row", () => {
    expect(depositGrossFigure(deposit("funded"))).toBe("$18")
    const eth: SipaDeposit = {
      ...deposit("funded"),
      amountAtomic: "123456789000000000",
      tokenAddress: "0x0000000000000000000000000000000000000000",
    }
    expect(depositGrossFigure(eth)).toBe("0.123456789 ETH") // debt-check-ignore: a figure, not copy
    expect(depositGrossFigure(eth, "row")).toBe("0.12346 ETH") // debt-check-ignore: a figure, not copy
  })
})
