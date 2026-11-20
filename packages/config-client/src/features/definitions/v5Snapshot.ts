import { z } from "zod"
import { httpUrl } from "../../fields.js"
import { defineFeature } from "../define.js"

/**
 * The node the wallet reads frozen Aztec v5 from, so operators can move v5 reads to the snapshot
 * service and back without a redeploy. It wins over the build's v5 archive URL and the retired
 * version's profile node. A node saved in Settings still wins over it.
 */
export const v5SnapshotFeature = defineFeature({
  id: "v5Snapshot",
  schema: z.strictObject({ nodeUrl: httpUrl }),
})
