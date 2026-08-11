import { describe, expect, it } from "vitest"
import { DEFAULT_PROFILES_DIR, loadProfilesDir, ProfileLoadError } from "../src/profiles.ts"
import { stagingDoc, writeProfilesDir } from "./helpers.ts"

/**
 * The documents this package ships and the file layer that loads them. Schema *rules* are the
 * contract's own concern and are tested in @obsidion/config-service.
 */

describe("shipped profiles", () => {
  it("every committed profile document validates strictly", () => {
    const profiles = loadProfilesDir(DEFAULT_PROFILES_DIR)
    expect(profiles.size).toBeGreaterThan(0)
    expect([...profiles.keys()]).toContain("staging")
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([stagingDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
