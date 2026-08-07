/**
 * GET /bundler/status — chain-derived {deployed, registered} keyed on (account, nameHash).
 * Advisory by design: a short-TTL cache fronts the RPC reads, so a negative can be stale
 * within the TTL — clients make terminal decisions on direct registry reads, never on this.
 * Mounted in app.ts as a standalone handler so createBundlerRouter's signature stays put.
 */

import type { RequestHandler } from "express"
import { z } from "zod"
import type { Address, Hex, PublicClient } from "viem"
import { readUserAddress } from "@oxide/l1-contracts"

import { respondHttpError } from "../../httpError.js"

const StatusQuerySchema = z.object({
  account: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  nameHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
})

const STATUS_CACHE_TTL_MS = 4_000
const STATUS_CACHE_MAX = 1_000

export function createBundlerStatusHandler(
  publicClient: PublicClient,
  registry: Address,
): RequestHandler {
  const cache = new Map<
    string,
    { value: { deployed: boolean; registered: boolean }; expiresAt: number }
  >()

  return async (req, res) => {
    const parsed = StatusQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      res.status(400).json({ error: "account and nameHash query params are required (0x hex)" })
      return
    }
    const account = parsed.data.account as Address
    const nameHash = parsed.data.nameHash as Hex
    const key = `${account.toLowerCase()}:${nameHash.toLowerCase()}`
    const hit = cache.get(key)
    if (hit && hit.expiresAt > Date.now()) {
      res.json(hit.value)
      return
    }
    if (hit) cache.delete(key)
    try {
      const [code, claimant] = await Promise.all([
        publicClient.getCode({ address: account }),
        readUserAddress(publicClient, registry, nameHash),
      ])
      const value = {
        deployed: !!code && code !== "0x",
        registered: claimant.toLowerCase() === account.toLowerCase(),
      }
      // Drop the oldest entry rather than the whole map: a wholesale clear on unique-key churn
      // strips caching from every live key at once and stampedes the RPC reads behind them.
      if (cache.size >= STATUS_CACHE_MAX) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(key, { value, expiresAt: Date.now() + STATUS_CACHE_TTL_MS })
      res.json(value)
    } catch (err) {
      respondHttpError(res, err, "bundler/status")
    }
  }
}
