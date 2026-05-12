import { afterEach, describe, expect, it, vi } from "vitest"
import type { DepositRecord } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn() },
  Share: { share: vi.fn() },
  StyleSheet: { absoluteFill: {}, create: (styles: unknown) => styles },
  View: "View",
}))

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  useNavigation: () => ({ navigate: vi.fn() }),
}))

vi.mock("expo-clipboard", () => ({
  setStringAsync: vi.fn(),
}))

vi.mock("@obsidion/front-core", () => ({
  ContactStorage: {
    get: () => ({
      initialize: vi.fn(),
      getEntries: vi.fn(async () => []),
    }),
  },
  ActivityFeed: {
    get: () => ({
      list: () => [],
      onChanged: vi.fn(() => vi.fn()),
    }),
  },
  DepositStorage: {
    get: () => ({
      list: () => [],
      load: vi.fn(async () => undefined),
      onListChanged: vi.fn(() => vi.fn()),
    }),
  },
  DepositTrackingService: {
    get: vi.fn(() => ({})),
  },
  WithdrawalStorage: {
    get: () => ({
      list: () => [],
      load: vi.fn(async () => undefined),
      onListChanged: vi.fn(() => vi.fn()),
    }),
  },
  registerAwaitingFundsDeposit: vi.fn(),
  useAccountContext: () => ({ obsidionAccount: null }),
  useTransactions: () => ({ transactions: [] }),
}))

vi.mock("../../modules/native-ui", () => ({
  NativeActivityView: "NativeActivityView",
  NativeManualTransferView: "NativeManualTransferView",
  NativeTxDetailView: "NativeTxDetailView",
}))

vi.mock("../../src/platform", () => ({
  asyncStorageAdapter: {},
}))

vi.mock("../../src/platform/bridge", () => ({
  bridgePhaseSubline: (phase: string) =>
    ({
      l1_pending: "Waiting for L1 confirmation...",
      detecting: "Detecting funds...",
      sweeping: "Sweeping into Aztec...",
      claiming: "Claiming on Aztec...",
      stalled: "Bridge stalled, retrying...",
      submitting: "Submitting to Aztec...",
      l2_mined: "Awaiting proof...",
      awaiting_proven: "Awaiting proof...",
      finalizing_l1: "Finalizing on L1...",
      done: "Complete",
      failed: "Failed",
    })[phase] ?? "Bridge in progress...",
  buildBridgeTxDetailDTO: vi.fn(),
}))

vi.mock("../../src/contexts/WalletConnectContext", () => ({
  useWalletConnect: () => ({
    depositAddress: null,
    generateDepositAddress: vi.fn(),
  }),
}))

vi.mock("../../src/contexts/BottomSheetContext", () => ({
  useBottomSheet: () => undefined,
}))

vi.mock("../../src/wallet/config", () => ({
  getL1TokenAddress: () => "0x0000000000000000000000000000000000000001",
  TARGET_CHAIN: { id: 1 },
}))

vi.mock("../../src/wallet/eip681", () => ({
  buildErc20TransferUriWithoutAmount: () => "ethereum:0x0000000000000000000000000000000000000001",
}))

vi.mock("../../src/config", () => ({
  ENS_GATEWAY_URL: "https://ens.example",
}))

vi.mock("../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import {
  transformDeposits,
  transformInFlightDeposits,
  transformInFlightWithdrawals,
  transformTransactions,
} from "../../app/(tabs)/activity"
import type { Transaction } from "@obsidion/front-core"

const NOW = 1_700_000_010_000
const DEPOSIT_ADDRESS = "0x0000000000000000000000000000000000000001"
const DEPOSIT_ADDRESS_2 = "0x0000000000000000000000000000000000000002"
const DEPOSIT_ADDRESS_3 = "0x0000000000000000000000000000000000000003"
const DEPOSIT_ADDRESS_6 = "0x0000000000000000000000000000000000000006"
const DEPOSIT_ADDRESS_7 = "0x0000000000000000000000000000000000000007"
const WALLET_ADDRESS = "0x0000000000000000000000000000000000000002"
const WITHDRAWAL_RECIPIENT = "0x0000000000000000000000000000000000000003"

function deposit(overrides: Partial<DepositRecord> = {}): DepositRecord {
  return {
    depositAddress: DEPOSIT_ADDRESS,
    l1TxHash: "0x0000000000000000000000000000000000000000000000000000000000000004",
    l1ChainId: 1,
    amount: "10",
    tokenSymbol: "USDC",
    walletAddress: WALLET_ADDRESS,
    phase: "sweeping",
    startTime: NOW - 5_000,
    ...overrides,
  } as DepositRecord
}

function withdrawal(overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord {
  return {
    localId: "withdraw-local",
    l2TxHash: "0x0000000000000000000000000000000000000000000000000000000000000005",
    recipient: WITHDRAWAL_RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "4",
    tokenSymbol: "USDC",
    phase: "awaiting_proven",
    startTime: NOW - 4_000,
    ...overrides,
  } as WithdrawalRecord
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("transformInFlightDeposits", () => {
  it("maps an in-flight deposit with pending state and phase label", () => {
    const result = transformInFlightDeposits([deposit({ phase: "sweeping" })], NOW)

    expect(result).toEqual([
      expect.objectContaining({
        id: DEPOSIT_ADDRESS,
        kind: "deposit",
        pending: true,
        phaseLabel: "Sweeping into Aztec...",
      }),
    ])
  })

  it("excludes hidden awaiting_funds and expired deposit phases", () => {
    const result = transformInFlightDeposits(
      [
        deposit({ depositAddress: DEPOSIT_ADDRESS_2, phase: "awaiting_funds" }),
        deposit({
          depositAddress: DEPOSIT_ADDRESS_3,
          phase: "expired",
          endTime: NOW - 500,
        }),
      ],
      NOW,
    )

    expect(result).toEqual([])
  })

  it("keeps a completed deposit in the flash window", () => {
    const result = transformInFlightDeposits(
      [deposit({ phase: "done", endTime: NOW - 500 })],
      NOW,
    )

    expect(result).toEqual([
      expect.objectContaining({
        pending: true,
        phaseLabel: "Complete",
      }),
    ])
  })

  it("drops a completed deposit after the flash window", () => {
    expect(
      transformInFlightDeposits([deposit({ phase: "done", endTime: NOW - 2_000 })], NOW),
    ).toEqual([])
  })

  it("warns and excludes a terminal deposit without endTime", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)

    expect(transformInFlightDeposits([deposit({ phase: "done", endTime: undefined })], NOW)).toEqual(
      [],
    )
    expect(warn).toHaveBeenCalledWith(
      "[Bridge] Terminal bridge record missing endTime:",
      expect.objectContaining({ id: DEPOSIT_ADDRESS, phase: "done" }),
    )
  })

  it("preserves normal deposit transform semantics outside the in-flight path", () => {
    const result = transformDeposits([deposit({ phase: "done", endTime: NOW })])

    expect(result[0]).toEqual(
      expect.objectContaining({
        kind: "deposit",
        pending: false,
      }),
    )
    expect(result[0]).not.toHaveProperty("phaseLabel")
  })
})

describe("transformInFlightWithdrawals", () => {
  it("maps an in-flight withdrawal with pending state and phase label", () => {
    const result = transformInFlightWithdrawals(
      [withdrawal({ phase: "awaiting_proven" })],
      NOW,
    )

    expect(result).toEqual([
      expect.objectContaining({
        kind: "withdraw",
        pending: true,
        phaseLabel: "Awaiting proof...",
      }),
    ])
  })

  it("keeps a failed withdrawal in the flash window", () => {
    const result = transformInFlightWithdrawals(
      [withdrawal({ phase: "failed", endTime: NOW - 1_499 })],
      NOW,
    )

    expect(result).toEqual([
      expect.objectContaining({
        pending: true,
        phaseLabel: "Failed",
      }),
    ])
  })

  it("returns an empty array for empty inputs", () => {
    expect(transformInFlightWithdrawals([], NOW)).toEqual([])
  })
})

describe("transformTransactions counterparty resolution", () => {
  const THEO_ADDRESS =
    "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12"
  const UNKNOWN_ADDRESS =
    "0x9999999999999999999999999999999999999999999999999999999999999999"

  function tokenTx(overrides: {
    action: "send" | "receive" | "faucet"
    to?: string
    from?: string
    txHash?: string
  }): Transaction {
    return {
      timestamp: 1_700_000_000_000,
      status: "success",
      txHash: overrides.txHash ?? "0xtxhash",
      action: overrides.action,
      token: { amount: 5, price: 1, symbol: "USDC" },
      to: overrides.to,
      from: overrides.from,
    } as unknown as Transaction
  }

  it("send with a matching contact renders the tag", () => {
    const result = transformTransactions(
      [tokenTx({ action: "send", to: THEO_ADDRESS })],
      (addr) => (addr === THEO_ADDRESS ? "theo" : undefined),
    )
    expect(result[0].counterparty).toBe("theo")
    expect(result[0].kind).toBe("sent")
  })

  it("send with no resolver falls back to a truncated address", () => {
    const result = transformTransactions([tokenTx({ action: "send", to: UNKNOWN_ADDRESS })])
    expect(result[0].counterparty).not.toBe(UNKNOWN_ADDRESS)
    expect(result[0].counterparty).toMatch(/^0x.+\.\.\.[0-9a-f]+$/)
  })

  it("send to an address with no contact match falls back to a truncated address", () => {
    const result = transformTransactions(
      [tokenTx({ action: "send", to: UNKNOWN_ADDRESS })],
      () => undefined,
    )
    expect(result[0].counterparty).toMatch(/^0x.+\.\.\.[0-9a-f]+$/)
  })

  it("receive with a tag-shaped from passes through unchanged regardless of resolver", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: "theo" })],
      () => "should-not-be-called",
    )
    expect(result[0].counterparty).toBe("theo")
  })

  it("receive with an address-shaped from resolves to a tag when the contact exists", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: THEO_ADDRESS })],
      (addr) => (addr === THEO_ADDRESS ? "theo" : undefined),
    )
    expect(result[0].counterparty).toBe("theo")
    expect(result[0].kind).toBe("received")
  })

  it("faucet rows still render the faucet label", () => {
    const result = transformTransactions([tokenTx({ action: "faucet" })], () => "ignored")
    expect(result[0].counterparty).toBe("Faucet drip")
  })
})

describe("bridge in-flight progression", () => {
  it("progresses from in-flight to terminal flash to removed", () => {
    expect(transformInFlightDeposits([deposit({ phase: "sweeping" })], NOW)[0].phaseLabel).toBe(
      "Sweeping into Aztec...",
    )
    expect(
      transformInFlightDeposits([deposit({ phase: "done", endTime: NOW })], NOW + 500)[0]
        .phaseLabel,
    ).toBe("Complete")
    expect(
      transformInFlightDeposits([deposit({ phase: "done", endTime: NOW })], NOW + 1_500),
    ).toEqual([])
  })

  it("keeps simultaneous terminal records through the same flash window", () => {
    const records = [
      deposit({ depositAddress: DEPOSIT_ADDRESS_6, phase: "done", endTime: NOW }),
      deposit({ depositAddress: DEPOSIT_ADDRESS_7, phase: "done", endTime: NOW }),
    ]

    expect(transformInFlightDeposits(records, NOW + 1_499)).toHaveLength(2)
    expect(transformInFlightDeposits(records, NOW + 1_500)).toEqual([])
  })
})
