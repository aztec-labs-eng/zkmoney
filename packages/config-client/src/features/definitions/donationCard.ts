import { z } from "zod"
import { httpUrl } from "../../fields.js"
import { defineFeature } from "../define.js"

/**
 * How the donation card on X reads a link's total: how often it reads again, and the Ethereum RPC
 * and block span of its log reads. The profile's own L1 RPC serves no old logs, so the card needs
 * one that does. Each field the card falls back from when absent.
 */
export const donationCardFeature = defineFeature({
  id: "donationCard",
  schema: z.strictObject({
    refreshSeconds: z.number().int().min(10).max(3600).optional(),
    logRpcUrl: httpUrl.optional(),
    logWindowBlocks: z.number().int().min(1).max(1_000_000).optional(),
  }),
})
