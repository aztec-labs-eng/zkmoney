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
  type PayoutTerms,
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
const PAIR = addressOf("9a")

const ID = idOf("a1")
const OTHER_ID = idOf("b2")

const FEE = 1n
const TIP = 20n
const PROVER_TIP = 3n
/** What the executor gets, and what it leaves a payout in the portal's asset. The multi-step one charges no fee. */
const EXECUTED = 500n
const PAYOUT = EXECUTED - FEE - TIP
const MULTI_STEP_PAYOUT = EXECUTED - TIP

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

const SUBSIDIZED: PayoutTerms = { ...termsOf(), executor: "plain", subsidy: SUBSIDY }
const MULTI_STEP: PayoutTerms = {
  executor: "multiStep",
  recipient: RECIPIENT,
  token: DAI,
  relayerTip: TIP,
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

/** The logs of a release of `executed`: the portal funds the executor, which pays `fee`, then logs `run`. */
const releaseOf = (
  id: Hex,
  run: Logged[],
  { portal = PORTAL, executed = EXECUTED, fee = [transfer(EXECUTOR, FEE_JAR, FEE)] } = {},
) => [
  transfer(portal, EXECUTOR, executed),
  ...fee,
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

const paid = transfer(EXECUTOR, RECIPIENT, PAYOUT)
const tipTo = (to: Address) => transfer(EXECUTOR, to, TIP)

describe("readReleaseOutcome", () => {
  it.each([
    { amounts: "equal", executed: EXECUTED },
    { amounts: "different", executed: EXECUTED * 2n },
  ])("gives two releases of $amounts amounts to one recipient in one tx their own", (other) => {
    const otherPayout = other.executed - FEE - TIP
    const receipt = receiptOf(
      ...releaseOf(ID, [paid, tipTo(RELAYER)]),
      ...releaseOf(OTHER_ID, [transfer(EXECUTOR, RECIPIENT, otherPayout), tipTo(RELAYER)], other),
    )

    expect(read(receipt)).toEqual({ kind: "paid", amount: PAYOUT })
    expect(read(receipt, termsOf(), OTHER_ID)).toEqual({ kind: "paid", amount: otherPayout })
  })

  it.each([
    { executor: "plain", terms: termsOf(), run: [paid, tipTo(RECIPIENT)] },
    {
      executor: "plain, with a gas subsidy",
      terms: SUBSIDIZED,
      run: [paid, tipTo(RECIPIENT), transfer(SUBSIDY, RECIPIENT, TIP / 2n)],
    },
    {
      executor: "stablecoin, with a gas share",
      terms: termsOf(StablecoinWithdrawalRoute.DAI),
      run: [
        transfer(EXECUTOR, PAIR, TIP),
        transfer(EXECUTOR, RECIPIENT, PAYOUT - TIP),
        tipTo(RECIPIENT),
      ],
      payout: PAYOUT - TIP,
    },
    {
      executor: "multi-step, which pays the tip first",
      terms: MULTI_STEP,
      run: [tipTo(RECIPIENT), transfer(EXECUTOR, RECIPIENT, MULTI_STEP_PAYOUT)],
      payout: MULTI_STEP_PAYOUT,
    },
    {
      executor: "multi-step, through an adapter",
      terms: MULTI_STEP,
      run: [
        tipTo(RECIPIENT),
        transfer(EXECUTOR, ADAPTER, MULTI_STEP_PAYOUT),
        transfer(ADAPTER, RECIPIENT, MULTI_STEP_PAYOUT),
      ],
      payout: MULTI_STEP_PAYOUT,
    },
  ])("leaves out a tip the recipient took: $executor", ({ terms, run, payout = PAYOUT }) => {
    const fee = terms.executor === "multiStep" ? [] : undefined
    const receipt = receiptOf(...releaseOf(ID, run, { fee }))
    expect(read(receipt, terms)).toEqual({ kind: "paid", amount: payout })
  })

  it("leaves out a subsidy the recipient took with no tip", () => {
    const amount = EXECUTED - FEE
    const run = [transfer(EXECUTOR, RECIPIENT, amount), transfer(SUBSIDY, RECIPIENT, TIP)]
    const terms = { ...SUBSIDIZED, relayerTip: 0n }
    expect(read(receiptOf(...releaseOf(ID, run)), terms)).toEqual({ kind: "paid", amount })
  })

  it("tells a payout from an equal tip to the relayer when the recipient also gets the fee", () => {
    const executed = FEE + TIP * 2n
    const amount = executed - FEE - TIP
    const run = [transfer(EXECUTOR, RECIPIENT, amount), tipTo(RELAYER)]
    const fee = [transfer(EXECUTOR, RECIPIENT, FEE)]
    const receipt = receiptOf(...releaseOf(ID, run, { executed, fee }))
    expect(read(receipt)).toEqual({ kind: "paid", amount })
  })

  it("reads a converted payout in its own token, whoever sends it", () => {
    const bought = PAYOUT / 2n
    const run = [
      transfer(EXECUTOR, ADAPTER, PAYOUT),
      transfer(ADAPTER, RECIPIENT, bought, USDC),
      tipTo(RECIPIENT),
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
      ...releaseOf(OTHER_ID, [paid, tipTo(RELAYER)]),
    )

    expect(read(receipt)).toEqual({ kind: "recovered", beneficiary, amount })
    expect(read(receipt, termsOf(), OTHER_ID)).toEqual({ kind: "paid", amount: PAYOUT })
  })

  it("names who a recovered multi-step release paid, whatever else is logged as its recovery", () => {
    const beneficiary = addressOf("c3")
    const receipt = receiptOf(
      recovered(ID, addressOf("d4"), EXECUTED),
      ...releaseOf(ID, [transfer(EXECUTOR, beneficiary, EXECUTED)], { fee: [] }),
      recovered(ID, beneficiary, EXECUTED),
      recovered(ID, addressOf("d4"), EXECUTED),
    )
    expect(read(receipt, MULTI_STEP)).toEqual({ kind: "recovered", beneficiary, amount: EXECUTED })
  })

  const throughAdapter = [
    transfer(EXECUTOR, ADAPTER, EXECUTED),
    transfer(ADAPTER, RECIPIENT, EXECUTED),
  ]
  const direct = [tipTo(RELAYER), transfer(EXECUTOR, RECIPIENT, MULTI_STEP_PAYOUT)]
  it.each([
    { names: "an address it never paid", to: addressOf("d4"), run: direct },
    { names: "its recipient, for all but the tip", to: RECIPIENT, run: direct },
    { names: "the adapter it paid first", to: ADAPTER, run: throughAdapter, untipped: true },
  ])("reads a multi-step payout beside a forged recovery to $names", ({ to, run, untipped }) => {
    const amount = untipped ? EXECUTED : MULTI_STEP_PAYOUT
    const receipt = receiptOf(...releaseOf(ID, run, { fee: [] }), recovered(ID, to, amount))
    const terms = untipped ? { ...MULTI_STEP, relayerTip: 0n } : MULTI_STEP
    expect(read(receipt, terms)).toEqual({ kind: "paid", amount })
  })

  const half = MULTI_STEP_PAYOUT / 2n
  it.each([
    { why: "there is no receipt", receipt: undefined },
    {
      why: "it is of another withdrawal",
      receipt: receiptOf(...releaseOf(OTHER_ID, [paid, tipTo(RELAYER)])),
    },
    {
      why: "a contract that is not the portal logs it, a recovery included",
      receipt: receiptOf(
        ...releaseOf(ID, [paid, tipTo(RELAYER)], { portal: addressOf("2b") }),
        recovered(ID, addressOf("c3"), PAYOUT),
      ),
    },
    {
      why: "the recipient was paid only outside the release",
      receipt: receiptOf(paid, ...releaseOf(ID, [tipTo(RELAYER)]), paid),
    },
    {
      why: "the one transfer can be the tip or the payout",
      receipt: receiptOf(...releaseOf(ID, [tipTo(RECIPIENT)])),
    },
    {
      why: "no transfer is where the executor pays the tip",
      receipt: receiptOf(...releaseOf(ID, [tipTo(RELAYER), paid])),
    },
    {
      why: "a contract that no term names paid the recipient too",
      receipt: receiptOf(
        ...releaseOf(ID, [paid, tipTo(RECIPIENT), transfer(SUBSIDY, RECIPIENT, TIP / 2n)]),
      ),
    },
    {
      why: "a multi-step release pays the recipient directly and through an adapter",
      terms: MULTI_STEP,
      receipt: receiptOf(
        ...releaseOf(
          ID,
          [
            tipTo(RELAYER),
            transfer(EXECUTOR, RECIPIENT, half),
            transfer(EXECUTOR, ADAPTER, MULTI_STEP_PAYOUT - half),
            transfer(ADAPTER, RECIPIENT, MULTI_STEP_PAYOUT - half),
          ],
          { fee: [] },
        ),
      ),
    },
  ])("is unknown when $why", ({ receipt, terms }) => {
    expect(read(receipt, terms)).toEqual({ kind: "unknown" })
  })
})
