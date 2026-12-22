import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { Fr, Point } from "@aztec-labs/aztec.js/fields"
import { deriveRecoveryAddress, encodePaylinkInline } from "@obsidion/sdk"
import { deriveStealthKey, isSettledSipaPhase, STUCK_SWEEP_MS } from "@obsidion/front-core"
import type {
  BridgeInRecord,
  Contact,
  FoundPayDetails,
  PaylinkTransaction,
  StoredRequest,
  SipaDeposit,
  Transaction,
  WithdrawalRecord,
} from "@obsidion/front-core"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { OxideEnvTuple, OxideFeature } from "@obsidion/core/types"
import { deploymentOfTuples, type PinnedOxideDeployment } from "@obsidion/core/oxide"
import { getAddress, parseUnits, type Address, type Hash, type Hex } from "viem"
import { DEMO_PENDING_BRIDGE_IN } from "./fakeBridgeIn"
import { DEMO_DEPOSIT_FEE, DEMO_L1_TOKEN, DEMO_PORTAL, DEMO_WITHDRAWAL_FEE } from "./fakeL1Rpc"
export { DEMO_L1_TOKEN }

export const DEMO_MSK_HEX = `0x${"2a".repeat(32)}`

export const DEMO_SIGNING_KEY_HEX = "11".repeat(32)

export const DEMO_HANDLE = "demo"
export const DEMO_CREDENTIAL_ID = "demo-credential"
export const DEMO_PASSKEY_PUBKEY_HEX = "c1".repeat(64)
export const DEMO_L2_ADDRESS = `0x${"1f".repeat(32)}`
export const DEMO_COMPLETE_ADDRESS = `0x${"ab".repeat(288)}`

export const DEMO_L2_TOKEN = `0x${"5c".repeat(32)}`

export const DEMO_NETWORK_ID = `0x${"de".repeat(20)}`

export const DEMO_L1_FUNDER = "0xf0de1000000000000000000000000000000fd0e1" as Address

export const DEMO_BALANCE_RAW = 1_284_500_000_000_000_000_000n

const DEMO_ACROSS_ESCROW_FACTORY = "0xac40550000000000000000000000000000000fac"

export const DEMO_ACROSS_EXIT: OxideFeature = {
  id: "fea-across-demo",
  project: "across",
  bridges: { dai: "brg-dai-demo" },
  contracts: { acrossBridgeEscrowFactory: DEMO_ACROSS_ESCROW_FACTORY },
  variables: {},
}

export const DEMO_OXIDE_TUPLE: OxideEnvTuple = {
  version: "demo",
  gitSha: "0".repeat(40),
  timestamp: new Date(0).toISOString(),
  deployedAt: new Date(0).toISOString(),
  deployedAtBlock: "0",
  portal: DEMO_PORTAL,
  token: DEMO_L1_TOKEN,
  l2Token: DEMO_L2_TOKEN,
  enclaveUrl: "https://enclave.invalid",
  pcr0: "0".repeat(96),
  rollupVersion: "1",
  sipaFactory: "0x5117a0000000000000000000000000000000fac7",
  forwardingTable: "0xf0a2000000000000000000000000000000000fb1",
  sipaResolver: "0x8e50100000000000000000000000000000005e12",
  registry: "0x1e61000000000000000000000000000000015ada",
  depositSubsidy: "0x5ab500000000000000000000000000000000d1da",
  withdrawalSubsidy: "0x5ab500000000000000000000000000000000d1db",
  plainWithdrawalExecutor: "0xe8ec000000000000000000000000000000000e8c",
  acrossBridgeEscrowFactory: DEMO_ACROSS_ESCROW_FACTORY,
  bridgeId: DEMO_ACROSS_EXIT.bridges.dai,
  features: [DEMO_ACROSS_EXIT],
}

export const DEMO_OXIDE_DEPLOYMENT: PinnedOxideDeployment = (() => {
  const deployment = deploymentOfTuples([DEMO_OXIDE_TUPLE])
  return { deployment, pinned: deployment.bridges[0]!, timestampMs: 0 }
})()

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const CONTACT_ADDRESSES = ["a1", "b2", "c3", "d4"].map((byte) => `0x${byte.repeat(32)}`)

const hash = (seed: string): Hash => `0x${seed.repeat(32).slice(0, 64)}` as Hash

const address = (seed: string): Address => `0x${seed.repeat(20).slice(0, 40)}` as Address

const l1Recipient = (seed: string): Address => getAddress(address(seed))

const atomic = (display: string): string => parseUnits(display, 18).toString()

type DemoRow = Transaction extends infer T
  ? T extends Transaction
    ? Omit<T, "id" | "amountAtomic"> & { amountAtomic?: bigint }
    : never
  : never

const keyed = (row: DemoRow): Transaction =>
  ({
    ...row,
    id: row.operationId ?? row.txHash,
    amountAtomic: row.amountAtomic ?? 0n,
  } as Transaction)

const daiToken = {
  address: DEMO_L2_TOKEN,
  name: WALLET_TOKEN_SYMBOL,
  symbol: WALLET_TOKEN_SYMBOL,
  decimals: 18,
  logo: "",
}

const dai = (amount: number) => ({ token: daiToken, amountAtomic: parseUnits(String(amount), 18) })

export function demoStealthKey() {
  return deriveStealthKey(Fr.fromHexString(DEMO_MSK_HEX))
}

interface DepositSpec {
  seed: string
  phase: SipaDeposit["phase"]
  amount: string
  ageMs: number
  netAmount?: string
  fee?: string
  inboxIndex?: string
  fundingTxHash?: Hash
  sweepTxHash?: Hash
  recoveryTxHash?: Hash
}

function depositFrom(spec: DepositSpec, now: number): SipaDeposit {
  const messageSecret = Fr.random()
  const recoveryAddress = deriveRecoveryAddress(
    demoStealthKey().publicKey,
    messageSecret,
  ).toString()
  const startTime = now - spec.ageMs
  const settled = isSettledSipaPhase(spec.phase)
  return {
    sipaAddress: address(spec.seed),
    recipientL2Address: DEMO_L2_ADDRESS,
    messageSecret: messageSecret.toString(),
    recipientHash: Fr.random().toString(),
    recoveryAddress,
    l1ChainId: 11155111,
    amountAtomic: parseUnits(spec.amount, DEFAULT_DECIMALS).toString(),
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    phase: spec.phase,
    startTime,
    endTime: settled ? startTime + 4 * MINUTE : undefined,
    tokenAddress: DEMO_L1_TOKEN,
    netAmount: spec.netAmount,
    fee: spec.fee,
    inboxIndex: spec.inboxIndex,
    fundingTxHash: spec.fundingTxHash,
    fundingFromAddress: spec.fundingTxHash ? DEMO_L1_FUNDER : undefined,
    walletAddress: spec.fundingTxHash ? DEMO_L1_FUNDER : undefined,
    walletName: spec.fundingTxHash ? "Rainbow" : undefined,
    sweepTxHash: spec.sweepTxHash,
    recoveryTxHash: spec.recoveryTxHash,
  }
}

const DEMO_FEE = DEMO_DEPOSIT_FEE.toString()

export function recoveryDeposits(now: number): SipaDeposit[] {
  return [
    {
      seed: "d1",
      phase: "recoverable" as const,
      amount: "0.2",
      ageMs: 3 * HOUR,
      fee: DEMO_FEE,
    },
    {
      seed: "d8",
      phase: "recoverable" as const,
      amount: "8400",
      ageMs: 90 * MINUTE,
      fee: DEMO_FEE,
    },
    {
      seed: "d2",
      phase: "sweeping" as const,
      amount: "18",
      ageMs: STUCK_SWEEP_MS + 20 * MINUTE,
      fee: DEMO_FEE,
    },
    {
      seed: "d3",
      phase: "sweeping" as const,
      amount: "42",
      ageMs: 2 * MINUTE,
      fee: DEMO_FEE,
    },
    {
      seed: "d4",
      phase: "recovered" as const,
      amount: "0.3",
      ageMs: 2 * DAY,
      fee: DEMO_FEE,
      recoveryTxHash: hash("4e"),
    },
    {
      seed: "d5",
      phase: "claimed" as const,
      amount: "249.75",
      ageMs: 5 * DAY,
      netAmount: atomic("249.75"),
      fee: DEMO_FEE,
      sweepTxHash: hash("7b"),
    },
    {
      seed: "d7",
      phase: "sweeping" as const,
      amount: "31",
      ageMs: STUCK_SWEEP_MS + 2 * HOUR,
      fee: DEMO_FEE,
      sweepTxHash: hash("8c"),
    },
  ].map((spec) => depositFrom(spec, now))
}

export function demoContacts(): Contact[] {
  return [
    { name: "Ada", address: CONTACT_ADDRESSES[0]!, tag: "ada", verified: true },
    { name: "Bo", address: CONTACT_ADDRESSES[1]!, tag: "bo", verified: true },
    { name: "Cleo", address: CONTACT_ADDRESSES[2]!, tag: "cleo", verified: true },
    { name: "Dmitri", address: CONTACT_ADDRESSES[3]!, tag: "dmitri" },
    {
      name: "Rainbow",
      address: DEMO_L1_FUNDER,
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "rainbow", provenance: "deposit-attested", userLabeled: true },
    },
    {
      name: "External Wallet",
      address: "0x5a7e0000000000000000000000000000000e71a1",
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "metamask", provenance: "saved-recipient" },
    },
    {
      name: "ether.fi Cash",
      address: l1Recipient("bb"),
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "etherfi", provenance: "saved-recipient" },
    },
  ]
}

export const STRANGER_ADDRESS = `0x${"1e".repeat(32)}`

export const STRANGER_TAG = "kai"

const DEMO_PAYLINK = "https://zk.money/link#demo"

function creatorLinkRows(now: number): Omit<PaylinkTransaction, "id">[] {
  const sec = (ms: number) => Math.floor(ms / 1000)
  const base = {
    action: "Pay To Email" as const,
    emailPaymentAction: "Pay To Email" as const,
    status: "success" as const,
    paylink: DEMO_PAYLINK,
    obsidionAccountAddress: DEMO_L2_ADDRESS,
    tokenAddress: DEMO_L2_TOKEN,
  }
  return [
    {
      ...base,
      flavor: "direct",
      ...dai(30),
      timestamp: now - 6 * DAY,
      txHash: hash("66"),
      payToEmailSecret: `0x${"71".repeat(32)}`,
      fallbackSecret: `0x${"81".repeat(32)}`,
      fromClaimable: sec(now + 5 * 60 * 1000),
      untilClaimable: sec(now + 7 * DAY),
      refundableUntil: sec(now + 7 * DAY),
    },
    {
      ...base,
      flavor: "email",
      to: "friend@example.com",
      ...dai(12),
      timestamp: now - 40 * DAY,
      txHash: hash("67"),
      payToEmailSecret: `0x${"72".repeat(32)}`,
      fallbackSecret: `0x${"82".repeat(32)}`,
      fromClaimable: 0,
      untilClaimable: sec(now - 10 * DAY),
      refundableUntil: sec(now - 10 * DAY),
    },
    {
      ...base,
      flavor: "direct",
      ...dai(20),
      timestamp: now - 30 * DAY,
      txHash: hash("6b"),
      payToEmailSecret: `0x${"75".repeat(32)}`,
      fallbackSecret: `0x${"85".repeat(32)}`,
      fromClaimable: 0,
      untilClaimable: sec(now - 2 * DAY),
      refundableUntil: sec(now - 2 * DAY),
    },
    {
      ...base,
      flavor: "direct",
      ...dai(75),
      timestamp: now - 13 * DAY,
      txHash: hash("68"),
      payToEmailSecret: `0x${"73".repeat(32)}`,
      fallbackSecret: `0x${"83".repeat(32)}`,
      fromClaimable: 0,
      untilClaimable: sec(now + 17 * DAY),
      refundableUntil: sec(now + 17 * DAY),
      isClaimed: true,
      paylink: undefined,
    },
    {
      ...base,
      flavor: "email",
      to: "nobody@example.com",
      ...dai(9),
      timestamp: now - 45 * DAY,
      txHash: hash("69"),
      payToEmailSecret: `0x${"74".repeat(32)}`,
      fallbackSecret: `0x${"84".repeat(32)}`,
      fromClaimable: 0,
      untilClaimable: sec(now - 15 * DAY),
      refundableUntil: sec(now - 15 * DAY),
      isRefunded: true,
      refundTxHash: hash("6a"),
      refundKind: "reclaim",
      paylink: undefined,
    },
  ]
}

function provingSince(at: number): number {
  return Math.max(at, performance.timeOrigin + 1)
}

export function demoTransactions(now: number): Transaction[] {
  const [ada, bo, cleo] = CONTACT_ADDRESSES as [string, string, string]
  const rows: DemoRow[] = [
    {
      action: "send",
      ...dai(18),
      to: ada,
      timestamp: provingSince(now - 2 * MINUTE),
      status: "pending",
      txHash: "",
      operationId: "demo-send-proving",
    },
    {
      action: "send",
      ...dai(27),
      to: cleo,
      timestamp: now - 2 * HOUR,
      status: "pending",
      txHash: "",
      operationId: "demo-send-interrupted",
    },
    {
      action: "send",
      ...dai(42),
      to: ada,
      timestamp: now - 25 * MINUTE,
      status: "pending",
      txHash: hash("11"),
    },
    {
      action: "receive",
      ...dai(120),
      from: "bo",
      senderL2Address: bo,
      to: DEMO_HANDLE,
      memo: "dinner split",
      timestamp: now - 5 * HOUR,
      status: "success",
      txHash: hash("22"),
    },
    {
      action: "send",
      ...dai(15.5),
      to: cleo,
      timestamp: now - 2 * DAY,
      status: "success",
      txHash: hash("33"),
    },
    {
      action: "send",
      ...dai(8),
      to: ada,
      timestamp: now - 3 * DAY,
      status: "failed",
      failure: {
        code: "tx.failed",
        detail: `Transaction ${hash("44")} was dropped. Reason: unknown`,
      },
      txHash: hash("44"),
    },
    {
      action: "receive",
      ...dai(64),
      from: "ada",
      senderL2Address: ada,
      to: DEMO_HANDLE,
      timestamp: now - 4 * DAY,
      status: "success",
      txHash: hash("55"),
      requestId: "req_demo_done",
    },
    ...creatorLinkRows(now),
    {
      action: "Claim With Email",
      emailPaymentAction: "Claim With Email",
      flavor: "direct",
      ...dai(45),
      timestamp: now - 7 * DAY,
      status: "success",
      txHash: hash("77"),
    },
    {
      action: "Claim Back",
      emailPaymentAction: "Claim Back",
      flavor: "direct",
      ...dai(22),
      timestamp: now - 8 * DAY,
      status: "success",
      txHash: hash("88"),
    },
    {
      action: "receive",
      ...dai(7.25),
      from: STRANGER_TAG,
      senderL2Address: STRANGER_ADDRESS,
      to: DEMO_HANDLE,
      timestamp: now - 11 * DAY,
      status: "success",
      txHash: hash("b9"),
    },
    {
      action: "send",
      ...dai(19),
      to: STRANGER_ADDRESS,
      timestamp: now - 12 * DAY,
      status: "success",
      txHash: hash("c9"),
    },
  ]
  return rows.map(keyed)
}

export function demoWithdrawals(now: number): WithdrawalRecord[] {
  const base = {
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    tokenDecimals: 18,
    recipientProvenance: "saved-recipient" as const,
    relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    withdrawalFee: DEMO_WITHDRAWAL_FEE.toString(),
  }
  return [
    {
      ...base,
      localId: "wdraw_demo_1",
      recipient: getAddress(DEMO_L1_FUNDER),
      amount: "75",
      rawAmount: atomic("75"),
      phase: "submitting",
      startTime: provingSince(now - 40_000),
    },
    {
      ...base,
      localId: "wdraw_demo_9",
      recipient: l1Recipient("dd"),
      amount: "33",
      rawAmount: atomic("33"),
      phase: "submitting",
      startTime: now - 2 * HOUR,
    },
    {
      ...base,
      localId: "wdraw_demo_2",
      recipient: l1Recipient("bb"),
      amount: "120",
      rawAmount: atomic("120"),
      phase: "l2_mined",
      startTime: now - 6 * MINUTE,
      phaseEnteredAt: now - 5 * MINUTE,
      l2TxHash: hash("a1"),
      blockNumber: 4211,
    },
    {
      ...base,
      localId: "wdraw_demo_3",
      recipient: l1Recipient("cc"),
      amount: "500",
      rawAmount: atomic("500"),
      phase: "awaiting_proven",
      startTime: now - 3 * HOUR,
      phaseEnteredAt: now - 3 * HOUR,
      l2TxHash: hash("b2"),
      blockNumber: 4100,
      withdrawalId: hash("b3") as Hex,
    },
    {
      ...base,
      localId: "wdraw_demo_4",
      recipient: l1Recipient("dd"),
      amount: "36",
      rawAmount: atomic("36"),
      phase: "finalizing_l1",
      startTime: now - 30 * MINUTE,
      phaseEnteredAt: now - 12 * MINUTE,
      l2TxHash: hash("c3"),
      blockNumber: 4180,
      withdrawalId: hash("c4") as Hex,
    },
    {
      ...base,
      localId: "wdraw_demo_7",
      recipient: l1Recipient("77"),
      amount: "210",
      rawAmount: atomic("210"),
      phase: "finalizing_l1",
      startTime: now - 5 * HOUR,
      phaseEnteredAt: now - 4 * HOUR,
      l2TxHash: hash("c7"),
      blockNumber: 4035,
      withdrawalId: hash("c8") as Hex,
    },
    {
      ...base,
      localId: "wdraw_demo_8",
      recipient: l1Recipient("88"),
      amount: "48",
      rawAmount: atomic("48"),
      phase: "finalizing_l1",
      startTime: now - 6 * HOUR,
      phaseEnteredAt: now - 5 * HOUR,
      l2TxHash: hash("c9"),
      blockNumber: 4020,
      withdrawalId: hash("ca") as Hex,
      finalizeTxHash: hash("cb") as Hex,
    },
    {
      ...base,
      localId: "wdraw_demo_5",
      recipient: l1Recipient("ee"),
      amount: "900",
      rawAmount: atomic("900"),
      phase: "done",
      startTime: now - 3 * DAY,
      endTime: now - 3 * DAY + 40 * MINUTE,
      l2TxHash: hash("d5"),
      blockNumber: 3120,
      withdrawalId: hash("d7") as Hex,
      l1TxHash: hash("d6") as Hex,
    },
    {
      ...base,
      localId: "wdraw_demo_10",
      recipient: l1Recipient("9a"),
      amount: "60",
      rawAmount: atomic("60"),
      phase: "done",
      startTime: now - 2 * DAY,
      endTime: now - 2 * DAY + 25 * MINUTE,
      l2TxHash: hash("e1"),
      blockNumber: 3480,
      withdrawalId: hash("e2") as Hex,
      l1TxHash: hash("e3") as Hex,
      swapOutput: "USDC",
      swapEscrow: address("5e"),
      swapExecuteTxHash: hash("e4") as Hex,
      bridgeOut: {
        provider: "across",
        chainId: 8453,
        chainName: "Base",
        minReceived: "59400000",
        acrossFee: "120000",
        nonce: hash("e5") as Hex,
        recoveryCommitment: hash("e6") as Hex,
        relayerTip: "0",
        fillTxHash: hash("e7") as Hex,
        filledAmount: "59610000",
      },
    },
    {
      ...base,
      localId: "wdraw_demo_6",
      recipient: l1Recipient("ff"),
      amount: "12",
      rawAmount: atomic("12"),
      phase: "failed",
      startTime: now - 8 * DAY,
      endTime: now - 8 * DAY + MINUTE,
      failure: { code: "withdrawal.failed", detail: "Passkey assertion returned no credential" },
    },
  ]
}

export function demoPayDetails(): FoundPayDetails {
  return {
    version: 1,
    lastId: 2,
    methods: [
      { id: 1, kind: "app", app: "revolut", handle: "@demo" },
      {
        id: 2,
        kind: "bank",
        country: "GB",
        name: "Demo Account",
        format: "gb",
        fields: { sortCode: "601613", account: "31926819" },
      },
    ],
  }
}

export function demoRequests(now: number, networkId: string): StoredRequest[] {
  const token = { tokenAddress: DEMO_L2_TOKEN, tokenDecimals: 18, networkId }
  return [
    {
      ...token,
      id: hash("0d"),
      tokenAddress: hash("1b"),
      contactTag: "",
      amountAtomic: atomic("10"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "pending",
      createdAt: now - MINUTE,
      kind: "link",
      note: "Pizza dinner",
      expiresAt: now + 7 * DAY,
      requesterTag: "demo",
      requesterAddress: hash("2c"),
    },
    {
      ...token,
      id: hash("0e"),
      tokenAddress: hash("1b"),
      contactTag: "",
      amountAtomic: atomic("25"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "pending",
      createdAt: now - 4 * MINUTE,
      kind: "link",
      note: "Concert ticket",
      expiresAt: now + 6 * DAY,
      requesterTag: "demo",
      requesterAddress: hash("2c"),
      sipaAddress: address("ea"),
    },
    {
      ...token,
      id: hash("0f"),
      tokenAddress: hash("1b"),
      contactTag: "",
      amountAtomic: atomic("40"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "pending",
      createdAt: now - 3 * HOUR,
      kind: "link",
      note: "Taxi home",
      expiresAt: now + 5 * DAY,
      requesterTag: "demo",
      requesterAddress: hash("2c"),
      claimedPaid: { method: 1, at: now - 30 * MINUTE },
      paidOutside: true,
    },
    {
      ...token,
      id: "req_demo_in",
      contactTag: "bo",
      amountAtomic: atomic("24"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "pending",
      createdAt: now - 90 * MINUTE,
      kind: "contact",
      note: "coffee run",
    },
    {
      ...token,
      id: "req_demo_out",
      contactTag: "cleo",
      amountAtomic: atomic("180"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "pending",
      createdAt: now - 20 * HOUR,
      kind: "contact",
    },
    {
      ...token,
      id: "req_demo_ada_out",
      contactTag: "ada",
      amountAtomic: atomic("23"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "pending",
      createdAt: now - 40 * MINUTE,
      kind: "contact",
      note: "Pizza dinner",
    },
    {
      ...token,
      id: "req_demo_ada_in",
      contactTag: "ada",
      amountAtomic: atomic("12"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "pending",
      createdAt: now - 3 * HOUR,
      kind: "contact",
      note: "tickets",
    },
    {
      ...token,
      id: "req_demo_ada_declined",
      contactTag: "ada",
      amountAtomic: atomic("10"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "declined",
      createdAt: now - 3 * DAY - HOUR,
      kind: "contact",
    },
    {
      ...token,
      id: "req_demo_stranger_mina",
      contactTag: "mina",
      amountAtomic: atomic("42"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "pending",
      createdAt: now - 2 * HOUR,
      kind: "contact",
      note: "Dinner split",
    },
    {
      ...token,
      id: "req_demo_stranger_paul",
      contactTag: "paul_c",
      amountAtomic: atomic("1250"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "pending",
      createdAt: now - 26 * HOUR,
      kind: "contact",
      note: "Invoice #204",
    },
    {
      ...token,
      id: "req_demo_stranger_jj",
      contactTag: "jj_8",
      amountAtomic: atomic("5"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "pending",
      createdAt: now - 3 * DAY,
      kind: "contact",
    },
    {
      ...token,
      id: "req_demo_share_owed",
      contactTag: "honktheg00se",
      amountAtomic: atomic("31"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "pending",
      createdAt: now - 30 * MINUTE,
      kind: "contact",
      note: "Dinner at Taberna",
      splitShare: true,
    },
    {
      ...token,
      id: "req_demo_share_paid",
      contactTag: "mina",
      amountAtomic: atomic("18"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "incoming",
      status: "paid",
      createdAt: now - 4 * HOUR,
      kind: "contact",
      note: "Lunch at Prado",
      splitShare: true,
    },
    {
      ...token,
      id: "req_demo_done",
      contactTag: "ada",
      amountAtomic: atomic("60"),
      asset: WALLET_TOKEN_SYMBOL,
      direction: "outgoing",
      status: "pending",
      createdAt: now - 9 * DAY,
      kind: "contact",
    },
  ]
}

export function activityDeposits(now: number): SipaDeposit[] {
  return [
    {
      seed: "e1",
      phase: "claimed" as const,
      amount: "399.75",
      ageMs: 8 * HOUR,
      netAmount: atomic("399.75"),
      fee: DEMO_FEE,
      fundingTxHash: hash("e6"),
      sweepTxHash: hash("e7"),
    },
    {
      seed: "ec",
      phase: "claimed" as const,
      amount: "499.75",
      ageMs: 40 * MINUTE,
      netAmount: atomic("499.75"),
      fee: DEMO_FEE,
      fundingTxHash: hash("ec"),
      sweepTxHash: hash("ed"),
      claimTxHash: hash("ee"),
    },
    {
      seed: "e2",
      phase: "sweeping" as const,
      amount: "95",
      ageMs: 3 * MINUTE,
      fee: DEMO_FEE,
    },
    {
      seed: "ea",
      phase: "sweeping" as const,
      amount: "25",
      ageMs: 2 * MINUTE,
      fee: DEMO_FEE,
    },
    {
      seed: "e3",
      phase: "pendingClaim" as const,
      amount: "74.75",
      ageMs: 2 * MINUTE,
      netAmount: atomic("74.75"),
      fee: DEMO_FEE,
      inboxIndex: "12",
      sweepTxHash: hash("eb"),
    },
    {
      seed: "e4",
      phase: "recoverable" as const,
      amount: "0.2",
      ageMs: 5 * HOUR,
      fee: DEMO_FEE,
    },
    {
      seed: "e9",
      phase: "recoverable" as const,
      amount: "8400",
      ageMs: 90 * MINUTE,
      fee: DEMO_FEE,
    },
    {
      seed: "e5",
      phase: "sweeping" as const,
      amount: "18",
      ageMs: STUCK_SWEEP_MS + 20 * MINUTE,
      fee: DEMO_FEE,
      fundingTxHash: hash("ea"),
    },
    {
      seed: "e6",
      phase: "recovered" as const,
      amount: "0.3",
      ageMs: 2 * DAY,
      fee: DEMO_FEE,
      recoveryTxHash: hash("e9"),
    },
    { seed: "e8", phase: "broadcast" as const, amount: "0", ageMs: 30 * MINUTE },
  ].map((spec) => depositFrom(spec, now))
}

export function demoBridgeIns(now: number, chainIds: readonly number[]): BridgeInRecord[] {
  const chain = (i: number) => chainIds[i % chainIds.length] ?? 0
  const bridgeIn = (spec: {
    hash: Hash
    chain: number
    symbol: string
    amount: string
    status: BridgeInRecord["status"]
    ageMs: number
    recipient?: Address
    fee?: string
    fillTxHash?: Hash
  }): BridgeInRecord => {
    const startTime = now - spec.ageMs
    const input = parseUnits(spec.amount, 6)
    const fee = spec.fee ? parseUnits(spec.fee, 6) : input / 1000n
    return {
      id: `bridge-in:${spec.hash}`,
      originTxHash: spec.hash,
      originChainId: spec.chain,
      depositor: DEMO_L1_FUNDER,
      recipient: spec.recipient ?? address("b9"),
      symbol: spec.symbol,
      inputAmount: input.toString(),
      outputAmount: (input - fee).toString(),
      fee: fee.toString(),
      inputDecimals: 6,
      outputSymbol: spec.symbol,
      outputDecimals: 6,
      status: spec.status,
      ...(spec.fillTxHash && { fillTxHash: spec.fillTxHash }),
      startTime,
      ...(spec.status !== "pending" && { endTime: startTime + 4 * MINUTE }),
    }
  }
  return [
    bridgeIn({
      hash: DEMO_PENDING_BRIDGE_IN,
      chain: chain(0),
      symbol: "USDC",
      amount: "500",
      status: "pending",
      ageMs: 2 * MINUTE,
    }),
    bridgeIn({
      hash: hash("b2"),
      chain: chain(1),
      symbol: "USDC",
      amount: "250",
      status: "filled",
      ageMs: 15 * MINUTE,
      recipient: address("e8"),
    }),
    bridgeIn({
      hash: hash("b5"),
      chain: chain(0),
      symbol: "USDC",
      amount: "500.5",
      fee: "0.5",
      status: "filled",
      ageMs: 45 * MINUTE,
      recipient: address("ec"),
      fillTxHash: hash("ec"),
    }),
    bridgeIn({
      hash: hash("b3"),
      chain: chain(0),
      symbol: "USDT",
      amount: "120",
      status: "refunded",
      ageMs: 3 * HOUR,
    }),
    bridgeIn({
      hash: hash("b4"),
      chain: chain(2),
      symbol: "USDC",
      amount: "80",
      status: "expired",
      ageMs: DAY,
    }),
  ]
}

export function demoClaimFragments(): { direct: string; email: string } {
  const escrowTagSecret = Point.fromString(
    "0x00000000000000000000000000000000000000000000000000000000000000010000000000000002cf135e7506a45d632d270d45f1181294833fc48d823f272c",
  )
  return {
    direct: encodePaylinkInline({
      secret: new Fr(0x11n),
      paylinkType: "paylinkDirect",
      classId: new Fr(0x22n),
      chainId: 31337,
      fallbackKeyHash: new Fr(0x23n),
      rollupVersion: 1,
      escrowTagSecret,
    }),
    email: encodePaylinkInline({
      secret: new Fr(0x33n),
      paylinkType: "paylinkEmail",
      classId: new Fr(0x44n),
      chainId: 31337,
      fallbackKeyHash: new Fr(0x45n),
      rollupVersion: 1,
      escrowTagSecret,
    }),
  }
}

export function demoEscrowAmount(_fragment: string): bigint {
  return parseUnits("100", 18)
}
export function demoFundingTxHash(_fragment: string): string {
  return "0x0093c3aabbccddeeff00112233445566778899aabbccddeeff00112233444623"
}
