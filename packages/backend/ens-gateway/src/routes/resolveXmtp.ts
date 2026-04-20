/**
 * XMTP Address Reverse Resolution Endpoint
 *
 * GET /resolve-xmtp/:xmtpAddress — reverse-resolves an XMTP Ethereum-format
 * address to the owning tag + canonical identity bundle. Used by the mobile
 * inbox to label inbound DMs from Obsidion users whose tag we haven't
 * cached yet.
 *
 * 400 on malformed address, 404 on unregistered address, 200 with the bundle
 * on hit. Input is case-insensitive; the stored casing is echoed in the
 * response.
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import { validateRequest } from "../middleware/validation.js"
import { resolveXmtpParamsSchema } from "../validation/resolveXmtpSchema.js"

export function createResolveXmtpRouter(userStore: IUserStore): Router {
  const router = Router()

  router.get(
    "/:xmtpAddress",
    validateRequest(resolveXmtpParamsSchema, "params"),
    async (req: Request, res: Response) => {
      try {
        const { xmtpAddress } = req.params as { xmtpAddress: string }
        const record = await userStore.resolveByXmtpAddress(xmtpAddress)
        if (!record) {
          res.status(404).json({ error: "xmtp address not registered" })
          return
        }
        res.status(200).json({
          tag: record.tag,
          l2Address: record.l2Address,
          rollupId: record.rollupId,
          taggingPublicKey: record.taggingPublicKey,
          xmtpAddress: record.xmtpAddress,
          xmtpInboxId: record.xmtpInboxId ?? null,
        })
      } catch (err) {
        console.error("[GET /resolve-xmtp/:xmtpAddress] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
