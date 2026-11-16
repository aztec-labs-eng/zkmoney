import { z } from "zod"
import { httpUrl } from "../../fields.js"
import { defineFeature } from "../define.js"

/**
 * The node the wallet reads frozen Aztec v5 from, so operators can move v5 reads to the snapshot
 * service and back without a redeploy. It overrides the build's v5 archive URL, not a profile
 * value; a node saved in Settings still wins.
 */
export const v5SnapshotFeature = defineFeature({
  id: "v5Snapshot",
  schema: z.strictObject({ nodeUrl: httpUrl }),
})
