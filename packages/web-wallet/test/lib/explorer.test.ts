// @vitest-environment node
/**
 * Drift from config-service's profiles: every chain a served profile bridges through has an explorer
 * in the wallet's list, so its addresses and transactions link to it instead of showing bare.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { chainAddressUrl, chainTxUrl } from "../../src/lib/explorer"

const PROFILES = ["prod-v6", "staging-v6"]

const bridgeChains = (profile: string): { chainId: number; name: string }[] =>
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(`../../../backend/config-service/features/${profile}.json`, import.meta.url),
      ),
      "utf8",
    ),
  ).features.across.chains

describe.each(PROFILES)("%s", (profile) => {
  it.each(bridgeChains(profile))("links $name", ({ chainId }) => {
    expect(chainAddressUrl(chainId, "0xabc")).toMatch(/^https:\/\/.+\/address\/0xabc$/)
    expect(chainTxUrl(chainId, "0xdef")).toMatch(/^https:\/\/.+\/tx\/0xdef$/)
  })
})
