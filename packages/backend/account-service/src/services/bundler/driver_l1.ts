/**
 * The viem-backed `DriverL1` — the concrete chain seam the RegistrationDriver drives through.
 *
 * Every bundler-EOA send is RAW: encodeFunctionData → signTransaction → eth_sendRawTransaction.
 * That is what lets the driver own an explicit nonce (same-nonce replacement and the cancel both
 * need it) and journal the fully-signed tx BEFORE it reaches the network — a `writeContract` call
 * would sign and broadcast in one step, leaving a crash-shaped hole between them.
 */

import {
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type WalletClient,
  EstimateGasExecutionError,
  TransactionReceiptNotFoundError,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseEventLogs,
} from "viem"
import { EntryPointAbi, OxideAccountFactoryAbi, type PackedUserOperation } from "@oxide/l1-contracts"

import { ENTRYPOINT, computeL1Fees } from "../../clients.js"
import type { FeeFloors, GasCaps } from "../../config.js"
import { OpRejectedError, type DriverL1, type Fees, type SignedTx } from "./registration_driver.js"

/** Estimates are point-in-time; pad so a slightly heavier block doesn't out-of-gas the send. */
const GAS_BUFFER_PCT = 120n
/** A cancel is a bare self-transfer — always the 21k floor. */
const CANCEL_GAS = 21_000n

export function createDriverL1(deps: {
  publicClient: PublicClient
  walletClient: WalletClient
  account: LocalAccount
  bundlerEOA: Address
  factory: Address
  beneficiary: Address
  chainId: bigint
  feeFloors: FeeFloors
  gasCaps: GasCaps
}): DriverL1 {
  const { publicClient, walletClient, account, bundlerEOA, factory, beneficiary, chainId, feeFloors, gasCaps } = deps

  const sign = async (to: Address, data: Hex, nonce: number, fees: Fees, gas: bigint): Promise<SignedTx> => {
    const rawTx = (await walletClient.signTransaction({
      account,
      chain: null,
      chainId: Number(chainId),
      to,
      data,
      nonce,
      gas,
      type: "eip1559",
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    } as never)) as Hex
    // The tx hash of a signed tx is the keccak of its serialization — known before broadcast,
    // which is exactly what makes the journal-then-send order possible.
    return { txHash: keccak256(rawTx), rawTx, fees }
  }

  const estimate = async (to: Address, data: Hex): Promise<bigint> => {
    try {
      const est = await publicClient.estimateGas({ account: bundlerEOA, to, data })
      return (est * GAS_BUFFER_PCT) / 100n
    } catch (err) {
      // The node executed it and it reverted -> the op is bad, and no retry changes that. A
      // transport failure is a different error type and stays retryable.
      if (err instanceof EstimateGasExecutionError) throw new OpRejectedError(err)
      throw err
    }
  }

  return {
    async currentFloor(): Promise<Fees> {
      const block = await publicClient.getBlock({ blockTag: "latest" })
      return computeL1Fees(block.baseFeePerGas ?? 0n, feeFloors, gasCaps)
    },

    pendingNonce: () => publicClient.getTransactionCount({ address: bundlerEOA, blockTag: "pending" }),

    async getCode(address: Address): Promise<Hex> {
      return (await publicClient.getCode({ address })) ?? ("0x" as Hex)
    },

    async receipt(txHash: Hex) {
      try {
        const r = await publicClient.getTransactionReceipt({ hash: txHash })
        return { success: r.status === "success" }
      } catch (err) {
        // Only a definitive "no receipt yet" means unmined. An RPC blip must NOT read as unmined —
        // that would let a row sail to drive_until and cancel a tx that actually landed.
        if (err instanceof TransactionReceiptNotFoundError) return null
        throw err
      }
    },

    async userOpSucceeded(txHash: Hex, userOpHash: Hex): Promise<boolean> {
      const r = await publicClient.getTransactionReceipt({ hash: txHash })
      const events = parseEventLogs({
        abi: EntryPointAbi,
        eventName: "UserOperationEvent",
        logs: r.logs.filter((l) => getAddress(l.address) === getAddress(ENTRYPOINT)),
      })
      const matched = events.find((e) => (e.args.userOpHash as Hex).toLowerCase() === userOpHash.toLowerCase())
      // No matching event on a mined handleOps means the op never executed — treat as failure.
      return matched ? (matched.args.success as boolean) : false
    },

    async signDeploy(nonce: number, fees: Fees, bootstrap: Address): Promise<SignedTx> {
      const data = encodeFunctionData({
        abi: OxideAccountFactoryAbi,
        functionName: "deploy",
        args: [bootstrap],
      })
      return sign(factory, data, nonce, fees, await estimate(factory, data))
    },

    async signBundle(nonce: number, fees: Fees, packedOp: PackedUserOperation): Promise<SignedTx> {
      const data = encodeFunctionData({
        abi: EntryPointAbi,
        functionName: "handleOps",
        args: [[packedOp], beneficiary],
      } as never)
      return sign(ENTRYPOINT, data, nonce, fees, await estimate(ENTRYPOINT, data))
    },

    async signCancel(nonce: number, fees: Fees): Promise<SignedTx> {
      // A self-transfer consumes the nonce without doing work, freeing the stream behind it.
      return sign(bundlerEOA, "0x", nonce, fees, CANCEL_GAS)
    },

    async broadcast(rawTx: Hex): Promise<void> {
      await publicClient.sendRawTransaction({ serializedTransaction: rawTx })
    },
  }
}
