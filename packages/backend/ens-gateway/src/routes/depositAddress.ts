/**
 * Deposit Address Endpoint
 *
 * GET /deposit-address/:tag — generates a fresh stealth deposit address for a
 * registered user. The mobile client and the zk.money web page both poll this.
 * Returns 404 if the tag isn't registered or has no stealth keys.
 *
 * v1 returns the bare `{ depositAddress }` (unsigned). The web page trusts it
 * over HTTPS. FUTURE: the page resolves `{name}.zk.money` via on-chain ENS
 * CCIP-Read (see ./resolve.ts) so the address is verified by the resolver
 * contract rather than trusted from this response.
 *
 * Served `Cache-Control: no-store` so no CDN/proxy returns one visitor's address
 * to another (R2). A per-tag cap on outstanding pending rows backstops the
 * anonymous, public minting surface (429).
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import type { StealthAddressService } from "../services/StealthAddressService.js"
import type { GatewayConfig } from "../utils/config.js"
import { validateRequest } from "../middleware/validation.js"
import {
  depositAddressParamsSchema,
  type DepositAddressParams,
} from "../validation/depositAddressSchema.js"

/**
 * Cap on outstanding unfunded (pending) deposit rows per tag. Bounds the public,
 * anonymous minting surface: per-IP rate limiting is IP-rotatable and the
 * relayer min-sweep floor only blocks uneconomic *sweeps*, not row *creation*,
 * so this is the per-tag backstop. Counted via getPendingAddresses + filter for
 * v1 — optimize to a per-user COUNT query if volume grows.
 */
const MAX_PENDING_PER_TAG = 20

export function createDepositAddressRouter(
  userStore: IUserStore,
  stealthService: StealthAddressService,
  stealthStore: IStealthAddressStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.get(
    "/:tag",
    validateRequest(depositAddressParamsSchema, "params"),
    async (req: Request<DepositAddressParams>, res: Response) => {
      try {
        const { tag } = req.params

        const resolution = await userStore.resolveTag(tag, config.rollupId)
        if (
          !resolution?.spendingPublicKey ||
          !resolution?.viewingKeyNodeXpriv ||
          !resolution?.refundBasePublicKey
        ) {
          res.status(404).json({ error: "User not registered for L1 deposits" })
          return
        }

        // Per-tag pending-row cap (abuse backstop).
        const pending = await stealthStore.getPendingAddresses()
        const pendingForTag = pending.filter(
          (r) => r.username === tag && r.status === "pending",
        ).length
        if (pendingForTag >= MAX_PENDING_PER_TAG) {
          res.status(429).json({ error: "TOO_MANY_PENDING" })
          return
        }

        const stealth = await stealthService.generate(
          resolution.spendingPublicKey as `0x${string}`,
          resolution.l2Address,
          tag,
          resolution.viewingKeyNodeXpriv,
          resolution.refundBasePublicKey as `0x${string}`,
        )

        res.setHeader("Cache-Control", "no-store")
        res.json({ depositAddress: stealth.depositAddress })
      } catch (err) {
        console.error("[GET /deposit-address/:tag] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
