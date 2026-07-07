import { afterEach, describe, expect, it, vi } from "vitest"
import type { DepositRecord, PaylinkTransaction } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { PaylinkActionEnum } from "@obsidion/core/constants"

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
  // Test-only sentinel: `resolveCounterparty` gates contact lookup on
  // `validateAddress`. Approximate the real check (Aztec L2 address →
  // 0x-prefixed 64-hex) so the counterparty tests exercise the
  // address-shaped vs tag-shaped branches realistically.
  validateAddress: (value: string) => /^0x[0-9a-fA-F]{1,64}$/.test(value),
  // Mirror the real `isZeroAddress` (front-core): all-zeros, 40- or 64-hex,
  // optional 0x prefix. The receive-counterparty resolver calls this first to
  // label zero-address mints "Faucet".
  isZeroAddress: (value: string | undefined | null) => {
    if (!value) return false
    const hex = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value
    return (hex.length === 40 || hex.length === 64) && /^0+$/.test(hex)
  },
  // Numeric constant — `transformTransactions`'s `canShowCancel` threshold
  // math (`now - submittedAtMs >= CANCEL_VISIBLE_THRESHOLD_MS`) silently
  // degrades to false when this is undefined, which would mask every
  // past-threshold test assertion. Pin to a small positive value so
  // threshold-crossing scenarios are actually exercised.
  CANCEL_VISIBLE_THRESHOLD_MS: 5_000,
  // Hooks / classes that `app/activity.tsx` imports at module load
  // time. None of them are invoked by the pure transform functions
  // under test; the stubs just prevent ReferenceError at module
  // evaluation.
  usePendingTxList: () => ({ pendingTxHashes: new Set(), pendingRecordsByHash: new Map() }),
  useAztecContext: () => ({ obsidionWallet: null, obsidionAccount: null }),
  TxLifecycleService: {
    getInstance: vi.fn(() => ({
      onListChanged: vi.fn(() => vi.fn()),
    })),
  },
  TxRaceStorage: {
    get: vi.fn(() => ({
      list: () => [],
      onChanged: vi.fn(() => vi.fn()),
    })),
  },
  PendingTxStore: {
    get: vi.fn(() => ({
      list: vi.fn(async () => []),
      onUpdated: vi.fn(() => vi.fn()),
    })),
  },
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
    }[phase] ?? "Bridge in progress..."),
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
  USE_SPONSOR_FPC: false,
  DEMO_SECURITY_LEVEL_DEFAULT: "demo",
  PROFILE_REFERRAL: "",
}))

vi.mock("../../src/profile/useUserProfile", () => ({
  useUserProfile: () => ({
    currentWalletIdentity: { tag: "test-tag" },
  }),
}))

// `useRequestRowActions` pulls in `useDeclineRequest` -> `XmtpClientManager` ->
// the real `@xmtp/react-native-sdk`, which isn't runnable under Node. Neither
// hook's behavior is under test here (see test/utils/requestRows.test.ts and
// the request-flow tests for that); stub both so module evaluation doesn't crash.
vi.mock("../../src/hooks/usePaymentRequests", () => ({
  usePaymentRequests: () => ({ requests: [], findById: () => undefined }),
}))

vi.mock("../../src/hooks/useRequestRowActions", () => ({
  useRequestRowActions: () => ({ onTransactionAction: vi.fn(), onRequestCardAction: vi.fn() }),
}))

vi.mock("../../src/utils/explorer", () => ({
  l1ExplorerTxUrl: (hash: string) => `https://l1.example/tx/${hash}`,
  l2ExplorerTxEffectsBase: () => "https://l2.example/tx/",
}))

import {
  splitHomeTransactions,
  transformDeposits,
  transformInFlightDeposits,
  transformInFlightWithdrawals,
  transformTransactions,
  transformWithdrawals,
} from "../../app/activity"
import type { Transaction } from "@obsidion/front-core"
import type { NativeHomeTransactionDTO } from "../../modules/native-ui"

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

describe("mint-funded deposits render Faucet (zero-address funder)", () => {
  const ZERO_FUNDER = "0x0000000000000000000000000000000000000000"

  it("transformDeposits: a zero fundingFromAddress reads Faucet, overriding the walletName fallback", () => {
    const result = transformDeposits([
      deposit({
        phase: "done",
        endTime: NOW,
        fundingFromAddress: ZERO_FUNDER,
        walletName: "External Wallet",
      }),
    ])
    expect(result[0].counterparty).toBe("Faucet")
  })

  it("transformDeposits: a zero walletAddress (no fundingFromAddress) reads Faucet", () => {
    const result = transformDeposits([
      deposit({ phase: "done", endTime: NOW, walletAddress: ZERO_FUNDER }),
    ])
    expect(result[0].counterparty).toBe("Faucet")
  })

  it("transformInFlightDeposits: a zero funder reads Faucet", () => {
    const result = transformInFlightDeposits(
      [deposit({ phase: "sweeping", fundingFromAddress: ZERO_FUNDER })],
      NOW,
    )
    expect(result[0].counterparty).toBe("Faucet")
  })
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
    const result = transformInFlightDeposits([deposit({ phase: "done", endTime: NOW - 500 })], NOW)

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

    expect(
      transformInFlightDeposits([deposit({ phase: "done", endTime: undefined })], NOW),
    ).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      "[Bridge] Terminal bridge record missing endTime:",
      expect.objectContaining({ id: DEPOSIT_ADDRESS, phase: "done" }),
    )
  })

  it("emits a terminal phase label on completed deposits outside the in-flight path", () => {
    const result = transformDeposits([deposit({ phase: "done", endTime: NOW })])

    expect(result[0]).toEqual(
      expect.objectContaining({
        kind: "deposit",
        pending: false,
        phaseLabel: "Complete",
      }),
    )
  })

  it("emits a Failed phase label on failed deposits", () => {
    const result = transformDeposits([deposit({ phase: "failed", endTime: NOW })])

    expect(result[0]).toEqual(
      expect.objectContaining({
        kind: "deposit",
        pending: false,
        phaseLabel: "Failed",
      }),
    )
  })

  it("leaves phaseLabel undefined for in-flight (non-terminal) deposits", () => {
    const result = transformDeposits([deposit({ phase: "sweeping" })])

    expect(result[0]).toEqual(
      expect.objectContaining({
        kind: "deposit",
        pending: true,
      }),
    )
    expect(result[0].phaseLabel).toBeUndefined()
  })
})

describe("transformInFlightWithdrawals", () => {
  it("maps an in-flight withdrawal with pending state and phase label", () => {
    const result = transformInFlightWithdrawals([withdrawal({ phase: "awaiting_proven" })], NOW)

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
  const THEO_ADDRESS = "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12"
  const UNKNOWN_ADDRESS = "0x9999999999999999999999999999999999999999999999999999999999999999"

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
    const result = transformTransactions([tokenTx({ action: "send", to: THEO_ADDRESS })], (addr) =>
      addr === THEO_ADDRESS ? "theo" : undefined,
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

  it("receive from the 64-hex (Aztec-native) zero address renders Faucet (mint)", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: "0x" + "0".repeat(64) })],
      () => undefined,
    )
    expect(result[0].counterparty).toBe("Faucet")
    expect(result[0].kind).toBe("received")
  })

  it("receive from the 40-hex (Ethereum-style) zero address renders Faucet (mint)", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: "0x" + "0".repeat(40) })],
      () => undefined,
    )
    expect(result[0].counterparty).toBe("Faucet")
  })

  it("zero-address mint guard precedes the tag resolver (never resolves a contact)", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: "0x" + "0".repeat(64) })],
      () => "should-not-be-used",
    )
    expect(result[0].counterparty).toBe("Faucet")
  })

  it("a normal unknown receive still renders Private Money (guard ordering)", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: UNKNOWN_ADDRESS })],
      () => undefined,
    )
    expect(result[0].counterparty).toBe("Private Money")
  })

  it("a zero-address mint receive gets a Faucet labelled avatar", () => {
    const result = transformTransactions(
      [tokenTx({ action: "receive", from: "0x" + "0".repeat(64) })],
      () => undefined,
    )
    expect(result[0].avatar).toMatchObject({ type: "contact", name: "Faucet" })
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

const USDC = {
  address: "0x0000000000000000000000000000000000000010",
  name: "USD Coin",
  symbol: "USDC",
  decimals: 6,
  logo: "",
  amount: 1.5,
  price: 1,
}

function paylinkClaim(overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction {
  return {
    timestamp: NOW,
    status: "pending",
    txHash: "0xclaim000000000000000000000000000000000000000000000000000000000001",
    action: PaylinkActionEnum.CLAIM,
    emailPaymentAction: PaylinkActionEnum.CLAIM,
    flavor: "email",
    token: USDC,
    kind: "paylink-claim",
    ...overrides,
  }
}

function paylinkRefund(overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction {
  return {
    timestamp: NOW,
    status: "pending",
    txHash: "0xrefund00000000000000000000000000000000000000000000000000000000001",
    action: PaylinkActionEnum.CLAIM_BACK,
    emailPaymentAction: PaylinkActionEnum.CLAIM_BACK,
    flavor: "email",
    token: USDC,
    kind: "paylink-refund",
    ...overrides,
  }
}

function paylinkCreate(overrides: Partial<PaylinkTransaction> = {}): PaylinkTransaction {
  return {
    timestamp: NOW,
    status: "pending",
    txHash: "0xcreate00000000000000000000000000000000000000000000000000000000001",
    action: PaylinkActionEnum.PAY,
    emailPaymentAction: PaylinkActionEnum.PAY,
    flavor: "email",
    token: USDC,
    kind: "paylink-create",
    ...overrides,
  }
}

const DEFAULT_OPTS = {
  pendingTxHashes: new Set<string>(),
  pendingRecordsByHash: new Map(),
  now: NOW,
}

describe("transformTransactions — paylink-claim / paylink-refund admission and projection", () => {
  it("admits a paylink-claim (email flavor) and projects as received via link", () => {
    const [dto] = transformTransactions([paylinkClaim()], undefined, DEFAULT_OPTS)
    expect(dto).toBeDefined()
    expect(dto!.kind).toBe("received")
    expect(dto!.counterparty).toBe("Received via link")
    expect(dto!.amountFormatted.startsWith("+")).toBe(true)
    expect(dto!.flowKind).toBeUndefined()
    expect(dto!.canShowCancel).toBe(false)
    expect(dto!.legKind).toBe("send")
  })

  it("admits a paylink-claim (zk flavor) and projects as received via link", () => {
    const [dto] = transformTransactions([paylinkClaim({ flavor: "zk" })], undefined, DEFAULT_OPTS)
    expect(dto!.counterparty).toBe("Received via link")
    expect(dto!.kind).toBe("received")
  })

  it("admits a paylink-claim (direct flavor) and projects as received via link", () => {
    const [dto] = transformTransactions(
      [paylinkClaim({ flavor: "direct" })],
      undefined,
      DEFAULT_OPTS,
    )
    expect(dto!.counterparty).toBe("Received via link")
    expect(dto!.kind).toBe("received")
  })

  it("admits a paylink-refund and projects as received with refund counterparty", () => {
    const [dto] = transformTransactions(
      [paylinkRefund({ flavor: "email" })],
      undefined,
      DEFAULT_OPTS,
    )
    expect(dto!.kind).toBe("received")
    expect(dto!.counterparty).toBe("Refunded via link")
    expect(dto!.amountFormatted.startsWith("+")).toBe(true)
    expect(dto!.flowKind).toBeUndefined()
    expect(dto!.canShowCancel).toBe(false)
  })

  it("renders the pre-submit synth-row state: empty txHash falls back to queueId for id", () => {
    const synth = paylinkClaim({
      txHash: "",
      queueId: "claim-q-1",
      operationId: "claim-op-1",
    })
    const [dto] = transformTransactions([synth], undefined, DEFAULT_OPTS)
    expect(dto!.id).toBe("claim-q-1")
    expect(dto!.txHash).toBeUndefined()
    expect(dto!.queueId).toBe("claim-q-1")
    expect(dto!.operationId).toBe("claim-op-1")
    expect(dto!.kind).toBe("received")
    expect(dto!.canShowCancel).toBe(false)
  })

  it("forces canShowCancel=false on claim rows even when a pending record exists past the visibility threshold", () => {
    // Without the override, computeRowVisibilityFlags would return true:
    // pending + hasPendingRecord + (now - submittedAt) >= threshold.
    const txHash = "0xclaim2000000000000000000000000000000000000000000000000000000000"
    const row = paylinkClaim({
      txHash,
      startTime: NOW - 10_000, // 10s > 5s mocked threshold
      status: "pending",
    })
    const opts = {
      pendingTxHashes: new Set<string>([txHash.toLowerCase()]),
      pendingRecordsByHash: new Map(),
      now: NOW,
    }
    const [dto] = transformTransactions([row], undefined, opts)
    expect(dto!.canShowCancel).toBe(false)
  })

  it("forces canShowCancel=false on refund rows even when a pending record exists past the visibility threshold", () => {
    const txHash = "0xrefund2000000000000000000000000000000000000000000000000000000000"
    const row = paylinkRefund({
      txHash,
      startTime: NOW - 10_000,
      status: "pending",
    })
    const opts = {
      pendingTxHashes: new Set<string>([txHash.toLowerCase()]),
      pendingRecordsByHash: new Map(),
      now: NOW,
    }
    const [dto] = transformTransactions([row], undefined, opts)
    expect(dto!.canShowCancel).toBe(false)
  })

  it("filters out a claim row that has no token (existing token-presence guard)", () => {
    const row = paylinkClaim()
    delete row.token
    expect(transformTransactions([row], undefined, DEFAULT_OPTS)).toHaveLength(0)
  })

  it("regression: paylink-create still projects as outgoingLink with '-' sign", () => {
    const [dto] = transformTransactions([paylinkCreate()], undefined, DEFAULT_OPTS)
    expect(dto!.kind).toBe("outgoingLink")
    expect(dto!.amountFormatted.startsWith("-")).toBe(true)
    expect(dto!.flowKind).toBe("paylink-create")
  })
})

describe("splitHomeTransactions — Home tab partitioning", () => {
  function transfer(overrides: Partial<NativeHomeTransactionDTO> = {}): NativeHomeTransactionDTO {
    return {
      id: "transfer-default",
      counterparty: "Alice",
      timestampMs: NOW,
      amountFormatted: "+$5.00",
      kind: "received",
      pending: false,
      ...overrides,
    }
  }

  const idsOf = (rows: NativeHomeTransactionDTO[]) => rows.map((r) => r.id)

  it("keeps a pending transfer out of the settled tab and a settled transfer out of pending", () => {
    const merged = [
      transfer({ id: "pending-t", kind: "sent", pending: true }),
      transfer({ id: "done-t", pending: false }),
    ]

    const { pending, settled } = splitHomeTransactions(merged, [], [])

    expect(idsOf(pending)).toEqual(["pending-t"])
    expect(idsOf(settled)).toEqual(["done-t"])
  })

  it("treats a phaseLabel='Pending' transfer as pending even when the flag is unset", () => {
    const merged = [transfer({ id: "p", pending: false, phaseLabel: "Pending" })]

    const { pending, settled } = splitHomeTransactions(merged, [], [])

    expect(idsOf(pending)).toEqual(["p"])
    expect(settled).toEqual([])
  })

  it("routes in-flight bridge rows to pending only and terminal bridge rows to settled", () => {
    const inFlightDep = deposit({ depositAddress: DEPOSIT_ADDRESS_2, phase: "sweeping" })
    const doneDep = deposit({
      depositAddress: DEPOSIT_ADDRESS_3,
      phase: "done",
      endTime: NOW - 5_000, // outside the ~1.5s terminal-flash window
    })
    const inFlightWd = withdrawal({
      localId: "wd-inflight",
      l2TxHash: "0x00000000000000000000000000000000000000000000000000000000000000a1",
      phase: "awaiting_proven",
    })
    const doneWd = withdrawal({
      localId: "wd-done",
      l2TxHash: "0x00000000000000000000000000000000000000000000000000000000000000a2",
      phase: "done",
      endTime: NOW - 5_000,
    })

    const merged = [
      ...transformDeposits([inFlightDep, doneDep]),
      ...transformWithdrawals([inFlightWd, doneWd]),
    ]
    const inFlightDeposits = transformInFlightDeposits([inFlightDep, doneDep], NOW)
    const inFlightWithdrawals = transformInFlightWithdrawals([inFlightWd, doneWd], NOW)

    const { pending, settled } = splitHomeTransactions(merged, inFlightDeposits, inFlightWithdrawals)

    expect(idsOf(pending).sort()).toEqual([DEPOSIT_ADDRESS_2, inFlightWd.l2TxHash].sort())
    expect(idsOf(settled).sort()).toEqual([DEPOSIT_ADDRESS_3, doneWd.l2TxHash].sort())

    // No id is shared between the two tabs (the reported double-show bug).
    const overlap = idsOf(settled).filter((id) => idsOf(pending).includes(id))
    expect(overlap).toEqual([])
  })

  it("shows a just-completed deposit in the flash window under pending ONLY (no double-show)", () => {
    const flashing = deposit({ phase: "done", endTime: NOW - 500 })

    const merged = transformDeposits([flashing]) // pending: false (phase terminal)
    const inFlightDeposits = transformInFlightDeposits([flashing], NOW) // kept by the flash window

    const { pending, settled } = splitHomeTransactions(merged, inFlightDeposits, [])

    expect(idsOf(pending)).toEqual([DEPOSIT_ADDRESS])
    expect(settled).toEqual([])
  })

  it("caps the settled tab to the limit and returns it newest-first", () => {
    const merged = Array.from({ length: 7 }, (_, i) =>
      transfer({ id: `t-${i}`, timestampMs: NOW + i * 1_000, pending: false }),
    )

    const { settled } = splitHomeTransactions(merged, [], [])

    expect(settled).toHaveLength(5)
    expect(idsOf(settled)).toEqual(["t-6", "t-5", "t-4", "t-3", "t-2"])
  })

  it("honors a custom settledLimit", () => {
    const merged = Array.from({ length: 4 }, (_, i) =>
      transfer({ id: `t-${i}`, timestampMs: NOW + i, pending: false }),
    )

    const { settled } = splitHomeTransactions(merged, [], [], 2)

    expect(idsOf(settled)).toEqual(["t-3", "t-2"])
  })

  it("returns the pending tab newest-first across transfers + bridge rows", () => {
    const inFlightDep = deposit({
      depositAddress: DEPOSIT_ADDRESS_2,
      phase: "sweeping",
      startTime: NOW - 1_000,
    })
    const merged = [
      transfer({ id: "old-pending", pending: true, timestampMs: NOW - 9_000 }),
      transfer({ id: "new-pending", pending: true, timestampMs: NOW - 100 }),
      ...transformDeposits([inFlightDep]),
    ]
    const inFlightDeposits = transformInFlightDeposits([inFlightDep], NOW)

    const { pending } = splitHomeTransactions(merged, inFlightDeposits, [])

    // newest (NOW-100) → deposit (NOW-1000) → oldest (NOW-9000)
    expect(idsOf(pending)).toEqual(["new-pending", DEPOSIT_ADDRESS_2, "old-pending"])
  })
})
