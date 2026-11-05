import { describe, expect, it } from "vitest"
import { isSupportedVersion } from "@obsidion/config-client"
import { holdingFeatureKey } from "@obsidion/core/oxide"
import { DEFAULT_PROFILES_DIR, loadProfilesDir } from "../src/profiles.ts"

describe("shipped profiles' holdings", () => {
  // The wallet takes a holding only from a feature whose id names its kind (`fea-vault-…`,
  // `fea-token-…`); a holding under any other id never shows.
  it("name each holding by a feature id its kind accepts", () => {
    const unaccepted = [...loadProfilesDir(DEFAULT_PROFILES_DIR).values()].flatMap(({ profile }) =>
      Object.entries(profile.versions).flatMap(([version, doc]) =>
        (isSupportedVersion(doc) ? doc.holdings ?? [] : [])
          .filter((h) => !new RegExp(`^fea-${holdingFeatureKey(h.kind, "")}.`).test(h.featureId))
          .map((h) => `${profile.profileId}@${version}: ${h.featureId}`),
      ),
    )
    expect(unaccepted).toEqual([])
  })
})
