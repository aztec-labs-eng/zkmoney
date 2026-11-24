import { readFileSync } from "node:fs"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { describe, expect, it } from "vitest"
import * as donation from "../../../../src/donation.js"
import { bundledLinkLocator } from "../../../../src/services/paylink/link/linkLocator.js"
import { pinnedLinkLocator } from "../../../../src/services/paylink/link/pinnedLinkLocator.js"

const PINS = JSON.parse(
  readFileSync(new URL("../../../../../contracts/pinned/pins.json", import.meta.url), "utf8"),
) as { link_locator: { artifacts: Record<string, { classId: string }> } }

describe("the pinned LinkLocator", () => {
  it("is the bundled class, as pins.json records it", async () => {
    const [pinned] = await pinnedLinkLocator.getKnownClassIds(DEFAULT_CONTRACTS.linkLocator)
    expect(pinned).toBe(
      PINS.link_locator.artifacts["link_locator-LinkLocator.json"]!.classId.toLowerCase(),
    )
    expect(await bundledLinkLocator.getKnownClassIds(DEFAULT_CONTRACTS.linkLocator)).toEqual([
      pinned,
    ])
  })

  it("is what @obsidion/sdk/donation reads, with the root's codec and total", async () => {
    const root = await import("../../../../src/services/paylink/link/linkLocator.js")
    expect(donation.decodeLinkFragment).toBe(root.decodeLinkFragment)
    expect(donation.LinkKind.Donation).toBe(3)
    expect(typeof donation.resolveShortDonation).toBe("function")
    expect(typeof donation.donationTotal).toBe("function")
  })
})
