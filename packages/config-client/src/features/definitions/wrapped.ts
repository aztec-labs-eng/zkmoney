import { z } from "zod"
import { defineFeature } from "../define.js"

/**
 * The year-end Wrapped pill on Accounts. Present, the pill shows while its campaign runs; absent,
 * it never shows. Operators turn the campaign on and off here without a redeploy.
 */
export const wrappedFeature = defineFeature({
  id: "wrapped",
  schema: z.strictObject({}),
})
