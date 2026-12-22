// The executors that paid withdrawals before the `MultiStepExecutor`: a rescan reads an old burn's recipient, fee and
// tip through them, so a new device still shows the withdrawal.
import { decodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import {
  bytesToBigInt,
  bytesToHex,
  getAddress,
  parseAbi,
  type Address,
  type PublicClient,
} from "viem"

const TERMS_ABI = parseAbi([
  "function PORTAL() view returns (address)",
  "function FEE() view returns (uint256)",
])

export interface RetiredExecutor {
  address: Address
  /** The portal whose withdrawals it paid. */
  portal: Address
  /** What it took from each withdrawal, in the asset's base units. */
  fee: bigint
}

export async function readRetiredExecutor(
  client: Pick<PublicClient, "readContract">,
  address: Address,
): Promise<RetiredExecutor> {
  const [portal, fee] = await Promise.all([
    client.readContract({ address, abi: TERMS_ABI, functionName: "PORTAL" }),
    client.readContract({ address, abi: TERMS_ABI, functionName: "FEE" }),
  ])
  return { address: getAddress(address), portal: getAddress(portal), fee }
}

/** What a payload the stablecoin executor read paid the recipient beside DAI. */
export interface RetiredPayout {
  output: "DAI" | "USDC" | "USDT"
  /** In `output`'s units. */
  minOut: bigint
  /** DAI sold for the recipient's ETH. */
  daiForGas: bigint
}

/** The stablecoin executor's outputs, by the payload's route byte. */
const OUTPUTS = { 0: "USDC", 1: "USDT", 2: "DAI" } as const

/**
 * `route (1) ‖ recipient (20) ‖ daiForGas (16) ‖ minOut (16) ‖ recovery commitment (32) ‖ relayer tip (16)`. The plain
 * executor's payload has another length, which tells the two apart.
 */
const STABLECOIN_PAYLOAD_BYTES = 101

/**
 * Who a retired executor's payload pays, its relayer tip, and the payout when it swapped one. A burn that paid an L1
 * escrow through the plain executor carries the escrow's terms in `memo`, which a direct one leaves empty.
 */
export function decodeRetiredPayload(
  payload: Buffer,
  memo: Buffer,
): {
  recipient: Address
  relayerTip: bigint
  payout?: RetiredPayout
  toEscrow?: true
} {
  if (payload.length !== STABLECOIN_PAYLOAD_BYTES) {
    const { recipient, relayerTip } = decodePlainWithdrawalPayload(payload)
    return {
      recipient: getAddress(recipient.toString()),
      relayerTip,
      ...(memo.length > 0 && { toEscrow: true }),
    }
  }
  const uint = (start: number) => bytesToBigInt(payload.subarray(start, start + 16))
  const output = OUTPUTS[payload[0] as keyof typeof OUTPUTS]
  if (!output) throw new Error(`Unknown stablecoin withdrawal route ${payload[0]}`)
  const [daiForGas, minOut, relayerTip] = [uint(21), uint(37), uint(85)]
  return {
    recipient: getAddress(bytesToHex(payload.subarray(1, 21))),
    relayerTip,
    ...(output === "DAI" && daiForGas === 0n ? {} : { payout: { output, minOut, daiForGas } }),
  }
}
