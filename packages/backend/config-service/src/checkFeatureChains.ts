import { createPublicClient, erc20Abi, http, type Address } from "viem"
import {
  FEATURES,
  type FeatureRegistry,
  type FeaturePath,
  type FeaturesDocument,
} from "@obsidion/config-client"
import type { ProfileTarget } from "./features.ts"

/** The reads the checks make on one chain. */
export interface ChainReader {
  getChainId(): Promise<number>
  getBlockNumber(): Promise<bigint>
  getCode(args: { address: Address }): Promise<string | undefined>
  readContract(args: {
    address: Address
    abi: typeof erc20Abi
    functionName: "symbol"
  }): Promise<string>
}

export type ChainReaderFor = (rpcUrl: string) => ChainReader

/** Batches as the wallet's bridge chain clients do, so an RPC that refuses a batch fails the check. */
const viemReader: ChainReaderFor = (rpcUrl) =>
  createPublicClient({ transport: http(rpcUrl, { batch: true }) }) as unknown as ChainReader

export interface ChainCheckResult {
  errors: string[]
  /** A token whose on-chain symbol differs, such as USDT0's "USD₮0": shown, never refused. */
  warnings: string[]
}

/**
 * Live reads before a publish, over what each feature says it names on chains: every RPC reports
 * its chain and answers a batch of reads, and every contract and token has code there. Too slow and too networked for `validate`.
 */
export async function checkFeatureChains<R extends FeatureRegistry = typeof FEATURES>(
  document: FeaturesDocument<R>,
  target: ProfileTarget,
  readerFor: ChainReaderFor = viemReader,
  registry: R = FEATURES as unknown as R,
): Promise<ChainCheckResult> {
  const errors: string[] = []
  const warnings: string[] = []
  const hasCode = async (reader: ChainReader, address: string, where: string) => {
    const code = await reader.getCode({ address: address as Address })
    if (!code || code === "0x") errors.push(`${where}: no contract at ${address}`)
  }
  const features = document.features as Record<string, unknown>
  for (const definition of registry) {
    const payload = features[definition.id]
    if (payload === undefined || !definition.onChain) continue
    const at = (path: FeaturePath) => ["features", definition.id, ...path].join(".")
    const refs = definition.onChain(payload)
    const l1 = readerFor(target.version.l1RpcUrl)
    for (const contract of refs.l1Contracts) await hasCode(l1, contract.address, at(contract.path))
    for (const chain of refs.chains) {
      const reader = readerFor(chain.rpcUrl)
      // Two reads at once go out as one batch.
      const chainId = await Promise.all([reader.getChainId(), reader.getBlockNumber()])
        .then(([id]) => id)
        .catch((e: unknown) => e as Error)
      if (chainId instanceof Error) {
        errors.push(
          `${at(chain.path)}.rpcUrl: ${chain.rpcUrl} does not answer a batch of reads (${
            chainId.message.split("\n")[0]
          })`,
        )
        continue
      }
      if (chainId !== chain.chainId) {
        errors.push(`${at(chain.path)}.rpcUrl: reports chain ${chainId}, not ${chain.chainId}`)
        continue
      }
      for (const contract of chain.contracts)
        await hasCode(reader, contract.address, at(contract.path))
      const seen = new Set<string>()
      for (const token of chain.tokens) {
        if (seen.has(token.address.toLowerCase())) continue
        seen.add(token.address.toLowerCase())
        const where = at(token.path)
        await hasCode(reader, token.address, where)
        const onChain = await reader
          .readContract({
            address: token.address as Address,
            abi: erc20Abi,
            functionName: "symbol",
          })
          .catch(() => undefined)
        if (onChain !== token.symbol)
          warnings.push(
            `${where}: ${token.address} reports symbol ${onChain ?? "(none)"}, not ${token.symbol}`,
          )
      }
    }
  }
  return { errors, warnings }
}
