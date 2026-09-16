import { afterEach, describe, expect, it, vi } from "vitest"
import type { PaylinkTransaction } from "@obsidion/front-core"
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

vi.mock("@obsidion/front-core", async () => {
  // Pull the real (pure) helpers directly; the rest of the module is
  // stubbed to keep the app's load-time deps out of these pure-transform tests.
  const { depositAmounts } = await import(
    "../../../../front-core/src/core/services/deposits/depositAmounts"
  )
  const { truncateMiddle } = await import("../../../../front-core/src/utils/shortenAddr")
  const { PAYLINK_STATUS_LABEL, paylinkStatusFor } = await import(
    "../../../../front-core/src/core/services/paylink/paylinkStatus"
  )
  return {
    depositAmounts,
    truncateMiddle,
    PAYLINK_STATUS_LABEL,
    paylinkStatusFor,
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
    WithdrawalStorage: {
      get: () => ({
        list: () => [],
        load: vi.fn(async () => undefined),
        onListChanged: vi.fn(() => vi.fn()),
      }),
    },
    SIPADepositStore: {
      get: () => ({
        list: () => [],
        load: vi.fn(async () => undefined),
        onListChanged: vi.fn(() => vi.fn()),
      }),
    },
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
    // Reason-precedence stub of the real eligibility check (buildPaylinkHistoryDetail calls it).
    // Mirrors the real precedence in refundParamsFromRow.ts: the "Pay To Email" gate is FIRST,
    // then refunded > claimed > migrated; a row carrying a refund window is eligible.
    paylinkRefundEligibility: (row: {
      emailPaymentAction?: string
      isRefunded?: boolean
      isClaimed?: boolean
      isMigrated?: boolean
      refundableUntil?: number
    }) =>
      row.emailPaymentAction !== "Pay To Email"
        ? { eligible: false, reason: "unavailable" }
        : row.isRefunded
        ? { eligible: false, reason: "refunded" }
        : row.isClaimed
        ? { eligible: false, reason: "claimed" }
        : row.isMigrated
        ? { eligible: false, reason: "migrated" }
        : row.refundableUntil != null
        ? { eligible: true }
        : { eligible: false, reason: "unavailable" },
    // Hooks / classes that `app/(tabs)/activity.tsx` imports at module load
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
  }
})

vi.mock("../../modules/native-ui", () => ({
  NativeActivityView: "NativeActivityView",
  NativeManualTransferView: "NativeManualTransferView",
  NativeTxDetailView: "NativeTxDetailView",
}))

vi.mock("../../src/platform/adapters", () => ({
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
  l2ExplorerTxUrl: (hash: string) => `https://l2.example/tx/${hash}`,
}))

import {
  transformSipaDeposits,
  transformTransactions,
  transformWithdrawals,
} from "../../app/(tabs)/activity"
import type { Transaction, WithdrawalRecord, SIPADepositRecord } from "@obsidion/front-core"

const NOW = 1_700_000_010_000

afterEach(() => {
  vi.restoreAllMocks()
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
      token: { amount: 5, price: 1, symbol: "DAI" },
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

const DAI = {
  address: "0x0000000000000000000000000000000000000010",
  name: "DAI",
  symbol: "DAI",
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
    token: DAI,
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
    token: DAI,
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
    token: DAI,
    kind: "paylink-create",
    ...overrides,
  }
}

const DEFAULT_OPTS = {
  pendingTxHashes: new Set<string>(),
  pendingRecordsByHash: new Map(),
  now: NOW,
}

describe("transformTransactions — migrated paylink row", () => {
  it("a migrated paylink-create row shows the Migrated label with no Cancel/Share CTA", () => {
    const [dto] = transformTransactions(
      [
        paylinkCreate({
          status: "success",
          isMigrated: true,
          paylink: "https://x/#frag",
          fallbackSecret: "0xtag",
          fromClaimable: 1000,
          untilClaimable: 2000,
        }),
      ],
      undefined,
      DEFAULT_OPTS,
    )
    expect(dto).toBeDefined()
    expect(dto!.paylink?.paylinkStatus).toBe("migrated")
    expect(dto!.phaseLabel).toBe("Migrated")
    // Cancel keys off `refundEligible` and Share off "Expired"/"Awaiting claim" — a migrated
    // row deliberately gets neither.
    expect(dto!.actions ?? []).toEqual([])
  })

  it("an unclaimed paylink-create row inside its refund window offers Cancel", () => {
    const [dto] = transformTransactions(
      [
        paylinkCreate({
          status: "success",
          paylink: "https://x/#frag",
          fallbackSecret: "0xtag",
          fromClaimable: 1000,
          untilClaimable: NOW / 1000 + 86_400,
          refundableUntil: NOW / 1000 + 86_400,
        }),
      ],
      undefined,
      DEFAULT_OPTS,
    )
    expect(dto!.paylink?.refundEligible).toBe(true)
    expect(dto!.actions).toContainEqual({ id: "refund", title: "Cancel", style: "neutral" })
  })
})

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

  it("does not surface the plain-send cancel-tx action on paylink rows", () => {
    const txHash = "0xcreate2000000000000000000000000000000000000000000000000000000000"
    const row = paylinkCreate({ txHash, startTime: NOW - 10_000, status: "pending" })
    const opts = {
      pendingTxHashes: new Set<string>([txHash.toLowerCase()]),
      pendingRecordsByHash: new Map(),
      now: NOW,
    }
    const [dto] = transformTransactions([row], undefined, opts)
    expect(dto!.actions?.some((a) => a.id === "cancel-tx")).not.toBe(true)
  })
})

describe("transformTransactions — card-level Cancel on pending sends", () => {
  const SEND_HASH = "0xsend10000000000000000000000000000000000000000000000000000000000a"
  const TO = "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12"

  function pendingSend(over: Partial<Transaction> = {}): Transaction {
    return {
      timestamp: NOW,
      startTime: NOW - 10_000, // 10s > 5s mocked threshold
      status: "pending",
      txHash: SEND_HASH,
      action: "send",
      to: TO,
      token: { amount: 5, price: 1, symbol: "USDC" },
      ...over,
    } as unknown as Transaction
  }

  const pastThreshold = {
    pendingTxHashes: new Set<string>([SEND_HASH.toLowerCase()]),
    pendingRecordsByHash: new Map(),
    now: NOW,
  }

  it("adds a cancel-tx action once a pending send is past the visibility threshold", () => {
    const [dto] = transformTransactions([pendingSend()], undefined, pastThreshold)
    expect(dto!.canShowCancel).toBe(true)
    expect(dto!.actions).toEqual([{ id: "cancel-tx", title: "Cancel", style: "neutral" }])
  })

  it("omits the cancel action while the send is still within the threshold", () => {
    const [dto] = transformTransactions([pendingSend({ startTime: NOW })], undefined, pastThreshold)
    expect(dto!.canShowCancel).toBe(false)
    expect(dto!.actions).toBeUndefined()
  })

  it("omits the cancel action for a settled send", () => {
    const [dto] = transformTransactions(
      [pendingSend({ status: "success" })],
      undefined,
      pastThreshold,
    )
    expect(dto!.actions).toBeUndefined()
  })
})

describe("transformWithdrawals — activity rows", () => {
  const RECIPIENT = "0x1111111111111111111111111111111111111111"

  function withdrawal(over: Partial<WithdrawalRecord> = {}): WithdrawalRecord {
    return {
      localId: "wdraw_1",
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "12.5",
      tokenSymbol: "DAI",
      phase: "l2_mined",
      startTime: NOW,
      ...over,
    } as WithdrawalRecord
  }

  it("projects an in-flight withdrawal as a pending withdraw row", () => {
    const [row] = transformWithdrawals([
      withdrawal({ l2TxHash: "0xabc", recipientAlias: "Rainbow" }),
    ])
    expect(row.kind).toBe("withdraw")
    expect(row.pending).toBe(true)
    expect(row.counterparty).toBe("Rainbow")
    expect(row.amountFormatted.startsWith("-")).toBe(true)
    expect(row.phaseLabel).toBeUndefined()
    expect(row.highLevelStatus).toBe("pending")
    expect(row.flowKind).toBe("withdraw")
    expect(row.id).toBe("0xabc")
  })

  it("uses localId as the row id (and shows cancel) before the burn is mined", () => {
    const [row] = transformWithdrawals([withdrawal({ phase: "submitting", l2TxHash: undefined })])
    expect(row.id).toBe("wdraw_1")
    expect(row.canShowCancel).toBe(true)
  })

  it("hides cancel once mined", () => {
    const [row] = transformWithdrawals([withdrawal({ phase: "finalizing_l1", l2TxHash: "0xabc" })])
    expect(row.canShowCancel).toBe(false)
  })

  it("done → not pending, Complete, successful", () => {
    const [row] = transformWithdrawals([withdrawal({ phase: "done", l2TxHash: "0xabc" })])
    expect(row.pending).toBe(false)
    expect(row.phaseLabel).toBe("Complete")
    expect(row.highLevelStatus).toBe("successful")
  })

  it("failed without a cancelReason → Failed", () => {
    const [row] = transformWithdrawals([withdrawal({ phase: "failed" })])
    expect(row.pending).toBe(false)
    expect(row.phaseLabel).toBe("Failed")
    expect(row.highLevelStatus).toBe("failed")
  })

  it("failed with a cancelReason → Cancelled", () => {
    const [row] = transformWithdrawals([
      withdrawal({ phase: "failed", cancelReason: "before-signing" }),
    ])
    expect(row.phaseLabel).toBe("Cancelled")
    expect(row.highLevelStatus).toBe("cancelled")
  })

  it("falls back to a truncated recipient when there is no alias", () => {
    const [row] = transformWithdrawals([withdrawal({ recipientAlias: undefined })])
    expect(row.counterparty).not.toBe(RECIPIENT)
    expect(row.counterparty).toMatch(/^0x.+\.\.\./)
  })
})

describe("transformSipaDeposits — net amount", () => {
  const base = {
    sipaAddress: "0x0000000000000000000000000000000000000001",
    recipientL2Address: "0x" + "11".repeat(32),
    messageSecret: "0x" + "22".repeat(32),
    recipientHash: "0x" + "33".repeat(32),
    recoveryAddress: "0x0000000000000000000000000000000000000009",
    l1ChainId: 11155111,
    amount: "100",
    tokenSymbol: "DAI",
    phase: "funded",
    startTime: NOW,
  } as SIPADepositRecord

  it("shows the net (gross - fee) while pending", () => {
    const [row] = transformSipaDeposits([
      { ...base, fee: "250000000000000000", fpcFundingCut: "0" },
    ])
    expect(row.amountFormatted).toBe("+$99.75")
  })

  it("shows the authoritative net once claimed", () => {
    const [row] = transformSipaDeposits([
      {
        ...base,
        phase: "claimed",
        amount: "99.75",
        netAmount: "99750000000000000000",
        fee: "250000000000000000",
        fpcFundingCut: "0",
      },
    ])
    expect(row.amountFormatted).toBe("+$99.75")
  })
})
