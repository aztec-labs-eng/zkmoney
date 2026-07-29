// @vitest-environment node
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  GPM_AAGUID,
  MSK_PRF_SALT,
  MSK_PRF_SALT_LABEL,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  contextualize,
  pickPrfSlot,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"

// The web wallet consumes the CANONICAL mskPrf copy from @obsidion/sdk; this
// pins it to the same fixture the sdk and wallet-mobile suites assert.
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../sdk/scripts/fixtures/mskPrfParity.json"), "utf8"),
) as {
  saltLabel: string
  saltHex: string
  contextualizedSaltHex: string
  slotByAaguid: Record<string, "first" | "second">
  failClosedAaguids: string[]
}

describe("mskPrf via @obsidion/sdk (golden-fixture parity)", () => {
  it("salt label + bytes match the fixture", () => {
    expect(MSK_PRF_SALT_LABEL).toBe(fixture.saltLabel)
    expect(Buffer.from(MSK_PRF_SALT).toString("hex")).toBe(fixture.saltHex)
  })

  it("contextualized salt K(C) matches the fixture", async () => {
    expect(Buffer.from(await contextualize(MSK_PRF_SALT)).toString("hex")).toBe(
      fixture.contextualizedSaltHex,
    )
  })

  it("the AAGUID slot table matches the fixture exactly", () => {
    for (const [aaguid, slot] of Object.entries(fixture.slotByAaguid)) {
      expect(pickPrfSlot(aaguid), aaguid).toBe(slot)
    }
    for (const aaguid of fixture.failClosedAaguids) {
      expect(() => pickPrfSlot(aaguid), aaguid).toThrow()
    }
    // Completeness: every accepted AAGUID must be pinned by the fixture —
    // same assertion as the mobile suite, so the two can't drift apart.
    const accepted = [
      "00000000-0000-0000-0000-000000000000",
      "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
      ONEPASSWORD_AAGUID,
      GPM_AAGUID,
      ...SECURITY_KEY_AAGUIDS,
    ]
    for (const aaguid of accepted) {
      expect(fixture.slotByAaguid[aaguid], `fixture missing ${aaguid}`).toBeDefined()
    }
  })
})
