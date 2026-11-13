/**
 * The save-time check of the chain RPC URLs typed in the endpoint editor: each URL that would
 * become a new override is asked its chain id, and one for another chain, or one that does not
 * answer, refuses the save.
 */
import { toFailure, type Failure } from "@obsidion/core/errors"
import type { ChainOverrides } from "./endpointOverrides"

export interface ChainProbe<C> {
  chain: C
  url: string
}

export type ChainProbeFailure<C> =
  | { chain: C; reason: "wrongChain"; found: number }
  | { chain: C; reason: "unreachable"; failure: Failure }

/** The chains whose typed URL would become a new override: non-empty and not the saved one. */
export function chainsToProbe<C extends { chainId: number }>(
  chains: readonly C[],
  typed: ChainOverrides,
  saved: ChainOverrides = {},
): ChainProbe<C>[] {
  return chains.flatMap((chain) => {
    const url = (typed[chain.chainId] ?? "").trim()
    return url !== "" && url !== saved[chain.chainId] ? [{ chain, url }] : []
  })
}

/** Probes every URL at once. The failures, in `probes` order; none means the save may go on. */
export async function checkChainOverrides<C extends { chainId: number }>(
  probes: readonly ChainProbe<C>[],
  readChainId: (url: string) => Promise<number>,
): Promise<ChainProbeFailure<C>[]> {
  const outcomes = await Promise.all(
    probes.map(async ({ chain, url }): Promise<ChainProbeFailure<C> | undefined> => {
      try {
        const found = await readChainId(url)
        return found === chain.chainId ? undefined : { chain, reason: "wrongChain", found }
      } catch (e) {
        return { chain, reason: "unreachable", failure: toFailure(e, "config.unreachable") }
      }
    }),
  )
  return outcomes.filter((outcome) => outcome !== undefined)
}
