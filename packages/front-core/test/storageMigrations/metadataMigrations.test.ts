// An upgrade run's record as an older build saved it, with words where this build saves codes.
import { describe, expect, it } from "vitest"
import {
  newMetadataMigration,
  type MetadataMigrationRecord,
} from "../../src/core/migration/metadataMigrationFlow"
import { migrateMetadataMigrationRecord } from "../../src/storageMigrations/metadataMigrations"

describe("an upgrade run an older build saved", () => {
  const run = newMetadataMigration("migration", "bound-deployments")

  it("reads its words as codes, in the order it saved them", () => {
    const cause = "relayer down"
    const waitReason = [
      "The fund that pays for moves is low. Try again later.",
      "Price data is out of date. Try again later.",
    ].join(" ")
    expect(
      migrateMetadataMigrationRecord({ ...run, phase: "waiting", error: cause, waitReason }),
    ).toEqual({
      ...run,
      phase: "waiting",
      error: { code: "migration.stepUnfinished", detail: cause },
      waitReason: ["migration.subsidyLow", "migration.priceStale"],
    })
  })

  it("keeps a record that already holds codes", () => {
    const record: MetadataMigrationRecord = {
      ...run,
      phase: "waiting",
      error: { code: "migration.allowanceSpent" },
      waitReason: ["migration.priceStale"],
    }
    expect(migrateMetadataMigrationRecord(structuredClone(record))).toEqual(record)
  })
})
