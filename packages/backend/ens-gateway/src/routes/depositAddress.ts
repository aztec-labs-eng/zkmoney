/**
 * Deposit Address Endpoint
 *
 * GET /deposit-address/:tag — generates a fresh stealth deposit address for a
 * registered user. Mobile-friendly alternative to the CCIP-Read flow: the
 * mobile client polls this endpoint to get a CREATE2 address it can fund from
 * a linked wallet, without needing to talk to the on-chain ENS resolver.
 *
 * Requires the user to have registered stealth keys (resolverPublicKey +
 * resolverKeyNodeXpriv). Returns 404 if the tag isn't registered or if the
 * user has no stealth keys on file.
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import type { StealthAddressService } from "../services/StealthAddressService.js"
import { validateRequest } from "../middleware/validation.js"
import {
  depositAddressParamsSchema,
  type DepositAddressParams,
} from "../validation/depositAddressSchema.js"

export function createDepositAddressRouter(
  userStore: IUserStore,
  stealthService: StealthAddressService,
  rollupId: string,
): Router {
  const router = Router()

  router.get("/:tag", validateRequest(depositAddressParamsSchema, "params"), async (req: Request<DepositAddressParams>, res: Response) => {
    try {
      const { tag } = req.params

      console.log(`[deposit-address] Looking up tag: "${tag}" with rollupId: "${rollupId}"`)
      const resolution = await userStore.resolveTag(tag, rollupId)
      console.log(
        `[deposit-address] resolveTag result:`,
        resolution
          ? {
              l2Address: resolution.l2Address,
              hasResolverPubKey: !!resolution.resolverPublicKey,
              hasResolverKeyNode: !!resolution.resolverKeyNodeXpriv,
              hasBaseRecoveryKey: !!resolution.baseRecoveryPublicKey,
            }
          : "NOT FOUND (null)",
      )

      if (
        !resolution?.resolverPublicKey ||
        !resolution?.resolverKeyNodeXpriv ||
        !resolution?.baseRecoveryPublicKey
      ) {
        console.log(
          `[deposit-address] User "${tag}" missing stealth keys — not registered for L1 deposits`,
        )
        res.status(404).json({ error: "User not registered for L1 deposits" })
        return
      }

      const stealth = await stealthService.generate(
        resolution.resolverPublicKey as `0x${string}`,
        resolution.l2Address,
        tag,
        resolution.resolverKeyNodeXpriv,
        resolution.baseRecoveryPublicKey as `0x${string}`,
      )
      res.json({ depositAddress: stealth.depositAddress })
    } catch (err) {
      console.error("[GET /deposit-address/:tag] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
