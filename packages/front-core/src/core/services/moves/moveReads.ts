// What every port reads of L1 the same way: a token's facts, a deposit's commitment and the clock.
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { erc20Abi } from "viem"
import type { Hex, PublicClient } from "viem"
import { findBlockAtTime } from "../../../oxide/deploymentScanRange"
import type { MoveRoutes } from "./types"

export type MovesL1 = Pick<
  PublicClient,
  | "readContract"
  | "getBlock"
  | "getBlockNumber"
  | "getChainId"
  | "getCode"
  | "getContractEvents"
  | "estimateMaxPriorityFeePerGas"
  | "simulateBlocks"
  | "call"
>

/** Reads `key`'s value once, and again only after a read that failed. */
export function readOnce<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>) {
  let value = cache.get(key)
  if (!value) {
    value = read()
    cache.set(key, value)
    value.catch(() => cache.delete(key))
  }
  return value
}

/** A token's symbol and decimals are fixed by the deployment: read once per port. */
export function l1MoveReads(
  l1: MovesL1,
): Pick<MoveRoutes, "token" | "commitment" | "head" | "blockAt"> {
  const tokens = new Map<string, Promise<{ symbol: string; decimals: number }>>()
  return {
    token: (address) =>
      readOnce(tokens, address.toLowerCase(), async () => {
        const read = <F extends "symbol" | "decimals">(functionName: F) =>
          l1.readContract({ address, abi: erc20Abi, functionName })
        const [symbol, decimals] = await Promise.all([read("symbol"), read("decimals")])
        return { symbol, decimals }
      }),
    commitment: async (secret, recipient) =>
      (await computeRecipientCommitment(secret, recipient)).toString() as Hex,
    head: () => l1.getBlockNumber(),
    async blockAt(timeMs) {
      const head = await l1.getBlockNumber()
      return (await findBlockAtTime(l1, Math.floor(timeMs / 1000), head)) ?? head
    },
  }
}
