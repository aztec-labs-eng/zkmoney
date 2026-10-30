/**
 * The wallet's verdict on the shared policy-manifest vectors. The config host's publish check is
 * pinned to the same file, so a document it publishes is one this reader loads.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { parseClaimFpcPolicyManifest } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"

const { vectors } = JSON.parse(
  readFileSync(resolve(__dirname, "../../fixtures/claimFpcPolicyManifestParity.json"), "utf8"),
) as { vectors: { label: string; wallet: "accept" | "reject"; manifest: unknown }[] }

describe("parseClaimFpcPolicyManifest against the shared publish vectors", () => {
  for (const { label, wallet, manifest } of vectors) {
    it(`${wallet}s ${label}`, async () => {
      const read = parseClaimFpcPolicyManifest(manifest)
      if (wallet === "accept") await expect(read).resolves.not.toHaveLength(0)
      else await expect(read).rejects.toThrow()
    })
  }
})
