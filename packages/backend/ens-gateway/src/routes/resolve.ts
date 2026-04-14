/**
 * CCIP-Read Gateway Endpoint
 *
 * GET /{sender}/{data} — handles EIP-3668 off-chain lookups from ENS clients.
 *
 * Flow:
 * 1. Decode ABI-encoded callData from URL (contains DNS-encoded name + inner call)
 * 2. Parse username from DNS name
 * 3. Look up user's stealth spending public key + L2 address on the configured rollup
 * 4. Generate fresh stealth deposit address
 * 5. Sign response
 * 6. Return ABI-encoded (address, uint64 expires, bytes sig)
 */

import { Router, type Request, type Response } from "express"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createPublicClient, http, decodeAbiParameters, encodeAbiParameters } from "viem"

import { extractUsername } from "../utils/dnsName.js"
import type { IUserStore } from "../stores/IUserStore.js"
import type { StealthAddressService } from "../services/StealthAddressService.js"
import type { SigningService } from "../services/SigningService.js"
import type { GatewayConfig } from "../utils/config.js"
import { validateRequest } from "../middleware/validation.js"
import { resolveParamsSchema, type ResolveParams } from "../validation/resolveSchema.js"

export function createResolveRouter(
  stealthService: StealthAddressService,
  signingService: SigningService,
  config: GatewayConfig,
  userStore: IUserStore,
): Router {
  const router = Router()
  const l1Client = createPublicClient({ transport: http(config.l1RpcUrl) })
  const rollupId = config.rollupId

  /**
   * GET /:sender/:data
   *
   * CCIP-Read gateway endpoint. The ENS client calls this URL template with:
   * - sender: the resolver contract address
   * - data: hex-encoded callData (ABI-encoded name + inner call from resolve())
   */
  router.get(
    "/:sender/:data",
    validateRequest(resolveParamsSchema, "params"),
    async (req: Request<ResolveParams>, res: Response) => {
      try {
        const { data } = req.params
        const callData = (data.startsWith("0x") ? data : `0x${data}`) as `0x${string}`

        // Decode the callData: abi.encode(name, data) from the resolver's resolve()
        const [dnsName] = decodeAbiParameters(
          [
            { type: "bytes", name: "name" },
            { type: "bytes", name: "data" },
          ],
          callData,
        )

        // Extract username from DNS-encoded name
        const username = extractUsername(dnsName as `0x${string}`)

        // Look up user on this rollup
        const resolution = await userStore.resolveTag(username, rollupId)
        if (
          !resolution ||
          !resolution.spendingPublicKey ||
          !resolution.viewingKeyNodeXpriv ||
          !resolution.refundBasePublicKey
        ) {
          res.status(404).json({ error: `User "${username}" not found` })
          return
        }

        // Generate fresh stealth address (deterministic via viewing key node)
        const stealth = await stealthService.generate(
          resolution.spendingPublicKey as `0x${string}`,
          AztecAddress.fromString(resolution.l2Address),
          username,
          resolution.viewingKeyNodeXpriv,
          resolution.refundBasePublicKey as `0x${string}`,
        )

        // Compute expiry using the L1 chain's block timestamp so it stays in sync
        // with on-chain block.timestamp (which can diverge from wall-clock time on local devnets)
        const block = await l1Client.getBlock()
        const expires = block.timestamp + BigInt(config.responseTtl)

        // Sign response
        // extraData is the same as callData (passed through from resolve())
        const signature = await signingService.sign(callData, stealth.depositAddress, expires)

        // ABI-encode the response: (address, uint64, bytes)
        const responseData = encodeAbiParameters(
          [
            { type: "address", name: "depositAddress" },
            { type: "uint64", name: "expires" },
            { type: "bytes", name: "signature" },
          ],
          [stealth.depositAddress, expires, signature],
        )

        res.json({ data: responseData })
      } catch (err) {
        console.error("[GET /:sender/:data] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
