// What one release paid, on receipts built from the contracts' own events, in the order the portal and the executors
// log them.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_DAI, MAINNET_USDC } from "@obsidion/l1-contracts/deposit_tokens.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  StablecoinWithdrawalRoute,
  encodeStablecoinWithdrawalPayload,
} from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { ZERO_K1_NOTE_SIGNATURE } from "@oxide/oxide-lib/types.js"
import { encodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  getAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem"
import { describe, expect, it } from "vitest"
import {
  readReleaseOutcome,
  requestedPayout,
} from "../../../src/oxide/withdrawal/releaseOutcome.js"

const addressOf = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const idOf = (byte: string): Hex => `0x${byte.repeat(32)}`

const DAI = getAddress(MAINNET_DAI.toString())
const USDC = getAddress(MAINNET_USDC.toString())
const PORTAL = addressOf("1a")
const EXECUTOR = addressOf("e0")
const RECIPIENT = addressOf("a1")
const RELAYER = addressOf("b2")
const FEE_JAR = addressOf("fe")
const SUBSIDY = addressOf("5b")
const ADAPTER = addressOf("ad")

const ID = idOf("a1")
const OTHER_ID = idOf("b2")

const FEE = 1n
const TIP = 20n
const PROVER_TIP = 3n
/** What the executor gets, and what it leaves a payout in the portal's asset. */
const EXECUTED = 500n
const PAYOUT = EXECUTED - FEE - TIP

/** The terms in the request of a withdrawal that pays `route`'s token and offers `TIP`. */
function termsOf(route?: StablecoinWithdrawalRoute) {
  const recipient = EthAddress.fromString(RECIPIENT)
  const request = encodeFinalizationData({
    executor: EthAddress.fromString(EXECUTOR),
    amount: EXECUTED + PROVER_TIP,
    proverTip: PROVER_TIP,
    randomness: new Fr(1n),
    withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
    userPayload:
      route === undefined
        ? encodePlainWithdrawalPayload({ recipient, relayerTip: TIP })
        : encodeStablecoinWithdrawalPayload({
            route,
            recipient,
            relayerTip: TIP,
            daiForGas: 0n,
            minOut: 1n,
            recoveryCommitment: `0x${"1".padStart(64, "0")}`,
          }),
  })
  return requestedPayout(`0x${request.toString("hex")}`, DAI)
}

type Logged = Pick<TransactionReceipt["logs"][number], "address" | "topics" | "data">

const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value])

const transfer = (from: Address, to: Address, value: bigint, token = DAI): Logged => ({
  address: token,
  topics: encodeEventTopics({
    abi: erc20Abi,
    eventName: "Transfer",
    args: { from, to },
  }) as Logged["topics"],
  data: uint(value),
})

/** The logs of a release of `EXECUTED`: the portal funds the executor, which logs `run`. */
const releaseOf = (id: Hex, run: Logged[], { portal = PORTAL, executed = EXECUTED } = {}) => [
  transfer(portal, EXECUTOR, executed),
  transfer(EXECUTOR, FEE_JAR, FEE),
  ...run,
  {
    address: portal,
    topics: encodeEventTopics({
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      args: { flow: 0, nullifier: id, executor: EXECUTOR },
    }) as Logged["topics"],
    data: uint(executed),
  },
]

const recovered = (id: Hex, to: Address, amount: bigint): Logged => ({
  address: EXECUTOR,
  topics: encodeEventTopics({
    abi: StablecoinWithdrawalExecutorAbi,
    eventName: "Recovered",
    args: { withdrawalId: id, recipient: to },
  }) as Logged["topics"],
  data: uint(amount),
})

const receiptOf = (...logs: Logged[]) => ({
  logs: logs.map((log, logIndex) => ({ ...log, logIndex } as TransactionReceipt["logs"][number])),
})

const read = (receipt: ReturnType<typeof receiptOf> | undefined, terms = termsOf(), id = ID) =>
  readReleaseOutcome(receipt, { withdrawalId: id, portal: PORTAL, asset: DAI }, terms)

describe("readReleaseOutcome", () => {
  it.each([
    { amounts: "equal", executed: EXECUTED },
    { amounts: "different", executed: EXECUTED * 2n },
  ])("gives two releases of $amounts amounts to one recipient in one tx their own", (other) => {
    const otherPayout = other.executed - FEE - TIP
    const tip = transfer(EXECUTOR, RELAYER, TIP)
    const receipt = receiptOf(
      ...releaseOf(ID, [transfer(EXECUTOR, RECIPIENT, PAYOUT), tip]),
      ...releaseOf(OTHER_ID, [transfer(EXECUTOR, RECIPIENT, otherPayout), tip], other),
    )

    expect(read(receipt)).toEqual({ kind: "paid", amount: PAYOUT })
    expect(read(receipt, termsOf(), OTHER_ID)).toEqual({ kind: "paid", amount: otherPayout })
  })

  it.each([
    {
      executor: "plain",
      run: [transfer(EXECUTOR, RECIPIENT, PAYOUT), transfer(EXECUTOR, RECIPIENT, TIP)],
    },
    {
      executor: "plain, with a gas subsidy",
      run: [
        transfer(EXECUTOR, RECIPIENT, PAYOUT),
        transfer(EXECUTOR, RECIPIENT, TIP),
        transfer(SUBSIDY, RECIPIENT, TIP / 2n),
      ],
    },
    {
      executor: "multi-step, which pays the tip first",
      run: [transfer(EXECUTOR, RECIPIENT, TIP), transfer(EXECUTOR, RECIPIENT, PAYOUT)],
    },
    {
      executor: "multi-step, through an adapter",
      run: [
        transfer(EXECUTOR, RECIPIENT, TIP),
        transfer(EXECUTOR, ADAPTER, PAYOUT),
        transfer(ADAPTER, RECIPIENT, PAYOUT),
      ],
    },
  ])("leaves out a tip the recipient took: $executor", ({ run }) => {
    expect(read(receiptOf(...releaseOf(ID, run)))).toEqual({ kind: "paid", amount: PAYOUT })
  })

  it("reads a converted payout in its own token, whoever sends it", () => {
    const bought = PAYOUT / 2n
    const run = [
      transfer(EXECUTOR, ADAPTER, PAYOUT),
      transfer(ADAPTER, RECIPIENT, bought, USDC),
      transfer(EXECUTOR, RECIPIENT, TIP),
    ]
    expect(read(receiptOf(...releaseOf(ID, run)), termsOf(StablecoinWithdrawalRoute.USDC))).toEqual(
      { kind: "paid", amount: bought },
    )
  })

  it("names who a recovered release paid instead, beside a release that paid its recipient", () => {
    const beneficiary = addressOf("c3")
    const amount = EXECUTED - FEE
    const receipt = receiptOf(
      ...releaseOf(ID, [transfer(EXECUTOR, beneficiary, amount)]),
      recovered(ID, beneficiary, amount),
      ...releaseOf(OTHER_ID, [transfer(EXECUTOR, RECIPIENT, PAYOUT)]),
    )

    expect(read(receipt)).toEqual({ kind: "recovered", beneficiary, amount })
    expect(read(receipt, termsOf(), OTHER_ID)).toEqual({ kind: "paid", amount: PAYOUT })
  })

  const paid = transfer(EXECUTOR, RECIPIENT, PAYOUT)
  it.each([
    { why: "there is no receipt", receipt: undefined },
    { why: "it is of another withdrawal", receipt: receiptOf(...releaseOf(OTHER_ID, [paid])) },
    {
      why: "a contract that is not the portal logs it, a recovery included",
      receipt: receiptOf(
        ...releaseOf(ID, [paid], { portal: addressOf("2b") }),
        recovered(ID, addressOf("c3"), PAYOUT),
      ),
    },
    {
      why: "the recipient was paid only outside the release",
      receipt: receiptOf(paid, ...releaseOf(ID, []), paid),
    },
    {
      why: "the one transfer can be the tip or the payout",
      receipt: receiptOf(...releaseOf(ID, [transfer(EXECUTOR, RECIPIENT, TIP)])),
    },
    {
      why: "two transfers can be the payout",
      receipt: receiptOf(...releaseOf(ID, [paid, transfer(EXECUTOR, RECIPIENT, PAYOUT / 2n)])),
    },
  ])("is unknown when $why", ({ receipt }) => {
    expect(read(receipt)).toEqual({ kind: "unknown" })
  })
})
