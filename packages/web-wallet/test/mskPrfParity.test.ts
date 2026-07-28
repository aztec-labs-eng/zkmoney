// @vitest-environment node
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { MSK_PRF_SALT, MSK_PRF_SALT_LABEL, contextualize, pickPrfSlot } from "@obsidion/sdk"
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

  it("the AAGUID slot table matches the fixture", () => {
    for (const [aaguid, slot] of Object.entries(fixture.slotByAaguid)) {
      expect(pickPrfSlot(aaguid), aaguid).toBe(slot)
    }
    for (const aaguid of fixture.failClosedAaguids) {
      expect(() => pickPrfSlot(aaguid), aaguid).toThrow()
    }
  })
})
