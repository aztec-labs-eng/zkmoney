import { z } from "zod"
import { httpUrl } from "../../fields.js"
import { defineFeature } from "../define.js"

export const v5SnapshotFeature = defineFeature({
  id: "v5Snapshot",
  schema: z.strictObject({ nodeUrl: httpUrl }),
})
