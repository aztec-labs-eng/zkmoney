import { isIP } from "node:net"
import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"
import { VIEWER_IP_HEADER } from "@obsidion/core/constants"

import type { Transak } from "../transak.js"
import { viewerKey } from "./events.js"

const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const OrderRequestSchema = z.object({ orderId: z.string().regex(ORDER_ID) })

// A session opens one widget, and each one is a Transak API call on the partner's key.
const sessionLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many sessions" },
})

// The wallet polls an open order every 5 seconds.
const orderLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many order reads" },
})

/** The wallet's Transak sell flow: opens widget sessions and reads the orders they make. */
export function createTransakRouter(transak: Transak | undefined): Router {
  const router = Router()

  router.post("/session", sessionLimiter, async (req, res) => {
    if (!transak) {
      res.status(503).json({ error: "transak not configured" })
      return
    }
    // Transak refuses a session opened from another address than the one it was minted for.
    const viewerIp = req.header(VIEWER_IP_HEADER)?.trim()
    if (!viewerIp || !isIP(viewerIp)) {
      res.status(400).json({ error: "no viewer address" })
      return
    }
    const widgetUrl = await transak.widgetUrl(viewerIp)
    if (widgetUrl) res.json({ widgetUrl })
    else res.status(502).json({ error: "session failed" })
  })

  router.post("/order", orderLimiter, async (req, res) => {
    if (!transak) {
      res.status(503).json({ error: "transak not configured" })
      return
    }
    const parsed = OrderRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: "invalid order id" })
      return
    }
    const order = await transak.order(parsed.data.orderId)
    if (order) res.json(order)
    else res.status(502).json({ error: "order read failed" })
  })

  return router
}
