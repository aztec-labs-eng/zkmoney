/**
 * Receipts of releases, built from the contracts' own events in the order the portal and the executors log them, and
 * the finalization requests that signed them.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  encodeStablecoinWithdrawalPayload,
  type StablecoinWithdrawalRoute,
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

export const addressOf = (byte: string) => getAddress(`0x${byte.repeat(20)}`)

export const DAI = getAddress(MAINNET_DAI.toString())
export const PORTAL = addressOf("1a")
export const EXECUTOR = addressOf("e0")
export const RECIPIENT = addressOf("a1")
export const RELAYER = addressOf("b2")
const FEE_JAR = addressOf("fe")

export const FEE = 1n
export const TIP = 20n
const PROVER_TIP = 3n
/** What the executor gets, and what it leaves a payout in the portal's asset. */
export const EXECUTED = 500n
export const PAYOUT = EXECUTED - FEE - TIP

/** The finalization request of a withdrawal that pays `RECIPIENT` `route`'s token and offers `TIP`. */
export function requestFor(route?: StablecoinWithdrawalRoute): Hex {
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
  return `0x${request.toString("hex")}`
}

export type Logged = Pick<TransactionReceipt["logs"][number], "address" | "topics" | "data">

const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value])

export const transfer = (from: Address, to: Address, value: bigint, token = DAI): Logged => ({
  address: token,
  topics: encodeEventTopics({
    abi: erc20Abi,
    eventName: "Transfer",
    args: { from, to },
  }) as Logged["topics"],
  data: uint(value),
})

/** The payout to `RECIPIENT`, and a relayer tip to `to`. */
export const paid = transfer(EXECUTOR, RECIPIENT, PAYOUT)
export const tipTo = (to: Address) => transfer(EXECUTOR, to, TIP)

/** The logs of a release of `executed`: the portal funds the executor, which pays `fee`, then logs `run`. */
export const releaseOf = (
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

/** The executor's `Recovered` log, which any caller of a multi-step operation can make it emit. */
export const recovered = (id: Hex, to: Address, amount: bigint): Logged => ({
  address: EXECUTOR,
  topics: encodeEventTopics({
    abi: StablecoinWithdrawalExecutorAbi,
    eventName: "Recovered",
    args: { withdrawalId: id, recipient: to },
  }) as Logged["topics"],
  data: uint(amount),
})

export const receiptOf = (...logs: Logged[]) => ({
  logs: logs.map((log, logIndex) => ({ ...log, logIndex } as TransactionReceipt["logs"][number])),
})
