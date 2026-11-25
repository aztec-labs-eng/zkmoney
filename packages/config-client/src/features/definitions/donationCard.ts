import { z } from "zod"
import { defineFeature } from "../define.js"

/**
 * How the donation card on X reads a link's total: how often it reads again, and the block span of
 * one log read. The RPC it reads through is the profile's. Each field the card falls back from
 * when absent.
 */
export const donationCardFeature = defineFeature({
  id: "donationCard",
  schema: z.strictObject({
    refreshSeconds: z.number().int().min(10).max(3600).optional(),
    logWindowBlocks: z.number().int().min(1).max(1_000_000).optional(),
  }),
})
