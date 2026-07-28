import { describe, expect, it, vi } from "vitest"

// Minimal Fr: mskPrf imports it at module load; never exercised here.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    constructor(public readonly bytes: Uint8Array) {}
    static fromBufferReduce(buf: Buffer | Uint8Array): Fr {
      return new Fr(new Uint8Array(buf))
    }
  }
  return { Fr }
})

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
} from "../../src/platform/passkey/mskPrf"

// Cross-realm parity: @obsidion/sdk holds the canonical copy of this module
// (consumed by the web wallet); the mobile wrapper/module-realm split makes
// runtime sharing impractical, so this realm keeps its own copy and both
// suites assert the same fixture — the copies cannot drift silently.
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../../sdk/scripts/fixtures/mskPrfParity.json"), "utf8"),
) as {
  saltLabel: string
  saltHex: string
  contextualizedSaltHex: string
  slotByAaguid: Record<string, "first" | "second">
  failClosedAaguids: string[]
}

describe("mskPrf golden-fixture parity (shared with @obsidion/sdk)", () => {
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
