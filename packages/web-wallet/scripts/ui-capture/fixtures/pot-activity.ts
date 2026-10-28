/**
 * `potsFixture=activity`: the pot and group money Activity lists, written to the stores its rows read.
 * Amounts carry more than two decimals so the rows show how they round.
 */
import {
  PaylinkActionEnum,
  WALLET_TOKEN_SYMBOL,
  WITHDRAW_RELAYER_TIP,
} from "@obsidion/core/constants"
import {
  GroupLedgerStore,
  PotActivityStore,
  SIPADepositStore,
  potEthAddId,
  potPayoutId,
  potRunId,
  type SIPADepositRecord,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { getAddress, parseUnits, type Hex } from "viem"
import {
  DEMO_HANDLE,
  DEMO_L1_FUNDER,
  DEMO_L1_TOKEN,
  DEMO_L2_ADDRESS,
  DEMO_L2_TOKEN,
} from "../../../src/dev/demoFixtures"
import { session } from "../../../src/platform/session"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"

const hex = (byte: string): Hex => `0x${byte.repeat(32)}`
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const atomic = (value: string) => parseUnits(value, 18).toString()
const l1 = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const dai = (amount: number) => ({
  address: DEMO_L2_TOKEN,
  name: WALLET_TOKEN_SYMBOL,
  symbol: WALLET_TOKEN_SYMBOL,
  decimals: 18,
  logo: "",
  amount,
  price: 1,
})

export interface SeededPot {
  fragment: string
  escrow: string
  name: string
  secret: string
}

export async function seedPotActivity(input: {
  now: number
  flights: SeededPot
  gift: SeededPot
  groupId: string
  maya: string
}): Promise<void> {
  const { now, flights, gift } = input
  const settle = hex("c1")
  const refund = hex("c2")

  const rows = [
    // Added from balance: the pot's own link row.
    {
      action: PaylinkActionEnum.PAY,
      emailPaymentAction: PaylinkActionEnum.PAY,
      flavor: "split",
      token: dai(50.257),
      payToEmailSecret: flights.secret,
      timestamp: now - 1 * HOUR,
      status: "success",
      txHash: hex("c3"),
    },
    {
      action: PaylinkActionEnum.PAY,
      emailPaymentAction: PaylinkActionEnum.PAY,
      flavor: "split",
      token: dai(25.5),
      payToEmailSecret: gift.secret,
      timestamp: now - 10 * MINUTE,
      status: "pending",
      txHash: hex("c4"),
    },
    // The same kind of add, filed by the scanner on another device.
    {
      action: "send",
      token: dai(20),
      to: flights.escrow,
      timestamp: now - 3 * HOUR,
      status: "success",
      txHash: hex("c5"),
    },
    // A pot run this device sent paid it back.
    {
      action: "receive",
      token: dai(12.349),
      from: flights.escrow,
      senderL2Address: flights.escrow,
      to: DEMO_HANDLE,
      timestamp: now - 5 * HOUR,
      status: "success",
      txHash: refund,
    },
    // Another member's run paid it out.
    {
      action: "receive",
      token: dai(100),
      from: gift.escrow,
      senderL2Address: gift.escrow,
      to: DEMO_HANDLE,
      timestamp: now - 6 * HOUR,
      status: "success",
      txHash: hex("c6"),
    },
    // A settle-up in the group.
    {
      action: "send",
      token: dai(42.375),
      to: input.maya,
      toTag: "maya",
      timestamp: now - 7 * HOUR,
      status: "success",
      txHash: settle,
    },
  ]
  const feed = session().activity
  for (const row of rows) {
    await feed.record({
      ...row,
      id: row.txHash,
      amountAtomic: parseUnits(String(row.token.amount), row.token.decimals),
    } as Transaction)
  }

  await GroupLedgerStore.get(webStorage).addSettledEdge(input.groupId, {
    groupId: input.groupId,
    fromTag: DEMO_HANDLE,
    toTag: "maya",
    amount: parseUnits("42.375", 18),
    txHash: settle,
    round: "1",
    settledAt: now - 7 * HOUR,
  })

  const activity = PotActivityStore.get(webStorage)
  await activity.add({
    kind: "run",
    id: potRunId(refund),
    at: now - 5 * HOUR,
    txHash: refund,
    reason: "refund",
    potAddress: flights.escrow,
  })
  await activity.add({
    kind: "ethAdd",
    id: potEthAddId(flights.escrow, 7n),
    at: now - 8 * HOUR,
    amount: atomic("100.456"),
    escrow: l1("e1"),
    potAddress: flights.escrow,
    potName: flights.name,
    fragment: flights.fragment,
  })
  await activity.add({
    kind: "payout",
    id: potPayoutId(l1("2d"), 31n),
    at: now - 9 * HOUR,
    amount: atomic("88.019"),
    potAddress: gift.escrow,
    potName: gift.name,
    fragment: gift.fragment,
  })
  await activity.add({
    kind: "payout",
    id: potPayoutId(l1("2d"), 32n),
    at: now - 10 * HOUR,
    amount: atomic("15"),
    reason: "pay",
  })

  // Added from Ethereum to the DAI side of the pot: this member's own, then another member's.
  const deposits = SIPADepositStore.get(webStorage)
  for (const [seed, potMember, ageMs] of [
    ["e2", 0, 11 * HOUR],
    ["e3", 1, 12 * HOUR],
  ] as const) {
    const startTime = now - ageMs
    const record: SIPADepositRecord = {
      sipaAddress: l1(seed),
      recipientL2Address: DEMO_L2_ADDRESS,
      messageSecret: hex("d1"),
      recipientHash: hex(seed),
      recoveryAddress: l1("d2"),
      l1ChainId: 11155111,
      amount: "60.5",
      netAmount: atomic("60.5"),
      tokenSymbol: WALLET_TOKEN_SYMBOL,
      tokenAddress: DEMO_L1_TOKEN,
      phase: "claimed",
      startTime,
      endTime: startTime + 4 * MINUTE,
      fundingTxHash: hex(`d${potMember + 5}`),
      fundingFromAddress: DEMO_L1_FUNDER,
      sweepTxHash: hex("d3"),
      claimTxHash: hex("d4"),
      intent: "pot",
      potFragment: flights.fragment,
      potMember,
    }
    const { sipaAddress, phase, ...rest } = record
    await deposits.upsert(sipaAddress, { ...rest, phase }, rest)
  }

  // Added from balance to the saving side: a move whose record is rebuilt from its burn.
  const burn: WithdrawalRecord = {
    localId: "wdraw_pot_add",
    tokenSymbol: WALLET_TOKEN_SYMBOL,
    tokenDecimals: 18,
    recipientProvenance: "saved-recipient",
    relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    recipient: l1("e4"),
    recipientAlias: flights.name,
    amount: "30.678",
    rawAmount: atomic("30.678"),
    phase: "l2_mined",
    startTime: now - 20 * MINUTE,
    phaseEnteredAt: now - 19 * MINUTE,
    l2TxHash: hex("c7"),
    blockNumber: 4300,
    skyMove: {
      direction: "in",
      factory: l1("f1"),
      recipientCommitment: hex("f2"),
      recoveryCommitment: hex("f3"),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      nonce: hex("f4"),
      pot: { address: flights.escrow, memberIndex: 0, arrivalSalt: hex("f5") },
    },
  }
  await session().withdrawals.create(burn)
}
