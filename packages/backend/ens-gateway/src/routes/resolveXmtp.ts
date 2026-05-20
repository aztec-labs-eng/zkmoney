/**
 * XMTP Address Reverse Resolution Endpoint
 *
 * GET /resolve-xmtp/:xmtpAddress — reverse-resolves an XMTP Ethereum-format
 * address to the owning tag + rollup-scoped L2 address. Used by the mobile
 * inbox to label inbound DMs from Obsidion users whose tag we haven't cached
 * yet.
 *
 * 400 on malformed address / missing rollup, 404 on unregistered address or
 * no active binding on the requested rollup, 200 on hit. Input is
 * case-insensitive; the stored casing is echoed in the response.
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import { validateRequest } from "../middleware/validation.js"
import {
  resolveXmtpParamsSchema,
  resolveXmtpQuerySchema,
  type ResolveXmtpQuery,
} from "../validation/resolveXmtpSchema.js"

export function createResolveXmtpRouter(userStore: IUserStore): Router {
  const router = Router()

  router.get(
    "/:xmtpAddress",
    validateRequest(resolveXmtpParamsSchema, "params"),
    validateRequest(resolveXmtpQuerySchema, "query"),
    async (req: Request, res: Response) => {
      try {
        const { xmtpAddress } = req.params as { xmtpAddress: string }
        const { rollup: rollupId } = req.query as unknown as ResolveXmtpQuery

        const record = await userStore.resolveByXmtpAddress(xmtpAddress, rollupId)
        if (!record) {
          res.status(404).json({ error: "xmtp address not registered" })
          return
        }
        res.status(200).json({
          tag: record.tag,
          l2Address: record.l2Address,
          xmtpAddress: record.xmtpAddress,
        })
      } catch (err) {
        console.error("[GET /resolve-xmtp/:xmtpAddress] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
