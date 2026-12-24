// An upgrade run's record as an older build saved it: words for codes, and a sponsorship step.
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

  it("reads its halt for changed deployments as a plan to prepare again, funds sent or not", () => {
    const halted = {
      ...run,
      phase: "needsAttention",
      halt: "account",
      haltedIn: "subscribing",
      allowance: "unknown",
      subscriptionStatus: "included",
    } as const
    expect(migrateMetadataMigrationRecord(halted)).toEqual({
      ...run,
      phase: "needsAttention",
      stale: true,
    })
    const sent = { bootstrapTx: "setup-tx", fundsSent: true }
    expect(migrateMetadataMigrationRecord({ ...halted, ...sent })).toEqual({
      ...run,
      ...sent,
      phase: "needsAttention",
      stale: true,
    })
  })

  it("reads its sponsorship step as a wait, and keeps the hash with the setups before it", () => {
    expect(
      migrateMetadataMigrationRecord({
        ...run,
        phase: "subscribing",
        bootstrapTx: "setup-tx",
        subscriptionTx: "sponsorship-tx",
        previousSetupTxs: ["earlier-tx"],
      }),
    ).toEqual({
      ...run,
      phase: "waiting",
      bootstrapTx: "setup-tx",
      previousSetupTxs: ["earlier-tx", "sponsorship-tx"],
    })
  })

  it("keeps a halt that this build stops for too", () => {
    const halted = { ...run, phase: "needsAttention", halt: "reverted" } as const
    expect(migrateMetadataMigrationRecord({ ...halted, haltedIn: "subscribing" })).toEqual({
      ...halted,
      haltedIn: "waiting",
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
