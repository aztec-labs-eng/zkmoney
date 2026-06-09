/**
 * Deposit Address Endpoint
 *
 * GET /deposit-address/:tag — generates a fresh stealth deposit address for a
 * registered user and returns it SIGNED so the zk.money web page can verify the
 * address before rendering it as a QR.
 *
 * Response: { depositAddress, token, chainId, expires, signature } where the
 * signature is the gateway signer's EIP-191 sign of
 * keccak256(abi.encodePacked(tag, depositAddress, token, chainId, expires)) —
 * the SPA recovers it and checks it equals the pinned signer (see
 * packages/zk-money-web/src/lib/gatewayClient.ts). Served `Cache-Control:
 * no-store` so no CDN/proxy returns one visitor's address to another (R2).
 *
 * Requires the user to have registered stealth keys; 404 otherwise. A per-tag
 * cap on outstanding pending rows backstops anonymous minting (429).
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import type { StealthAddressService } from "../services/StealthAddressService.js"
import type { SigningService } from "../services/SigningService.js"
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
  signingService: SigningService,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.get(
    "/:tag",
    validateRequest(depositAddressParamsSchema, "params"),
    async (req: Request<DepositAddressParams>, res: Response) => {
      try {
        // Normalized by the validation middleware (strips @ / .zk.money,
        // lowercases) — this is the exact string the signature is computed over.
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

        // Sign the response so the SPA can verify the address before rendering.
        // Wall-clock expiry (matches the SPA's Date.now() check), not the L1
        // block timestamp the CCIP path uses.
        const token = config.tokenAddress
        const chainId = Number(config.l1ChainId)
        const expires = Math.floor(Date.now() / 1000) + config.responseTtl
        const signature = await signingService.signDepositResponse(
          tag,
          stealth.depositAddress,
          token,
          BigInt(chainId),
          BigInt(expires),
        )

        res.setHeader("Cache-Control", "no-store")
        res.json({ depositAddress: stealth.depositAddress, token, chainId, expires, signature })
      } catch (err) {
        console.error("[GET /deposit-address/:tag] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
