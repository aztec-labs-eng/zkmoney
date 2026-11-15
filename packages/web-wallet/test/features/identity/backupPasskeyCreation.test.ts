// @vitest-environment node
import { encodeUserHandle } from "@obsidion/passkey-web"
import type { Address } from "viem"
import { describe, expect, it } from "vitest"
import { backupUserName } from "../../../src/features/identity/backupPasskeyCreation"

const OWNER = `0x${"ab".repeat(20)}` as Address

describe("backupUserName", () => {
  it("uses the tag when the identity has one", () => {
    expect(backupUserName("brave-otter-42", OWNER)).toBe("brave-otter-42")
  })

  it("falls back to a short owner the user handle accepts", () => {
    for (const handle of [undefined, ""]) {
      const name = backupUserName(handle, OWNER)
      expect(name).toBe("0xabab…abab")
      expect(() => encodeUserHandle(name)).not.toThrow()
    }
    expect(() => encodeUserHandle(OWNER)).toThrow()
  })
})
