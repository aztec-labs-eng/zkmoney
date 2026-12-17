import type { BackupRotationRecord } from "@obsidion/front-core/headless"
import { bytesToBase64Url } from "@obsidion/passkey-web"
import { describe, expect, it } from "vitest"
import { phoneKeyAttempts } from "../src/app/phoneKeyAdds"

/** An add's record whose new key's credential id starts with `mark`. */
const record = (attemptId: string, mark: number[]) =>
  ({
    attemptId,
    backup: {
      credentialId: bytesToBase64Url(new Uint8Array([...mark, ...Array(16 - mark.length).fill(7)])),
    },
  } as BackupRotationRecord)

describe("phoneKeyAttempts", () => {
  it("names the adds whose key carries the phone key's mark, zkpk, and no other", () => {
    const records = [record("a1", [0x7a, 0x6b, 0x70, 0x6b]), record("a2", [0x7a, 0x6b, 0x70, 0x01])]
    expect(phoneKeyAttempts(records)).toEqual(["a1"])
  })
})
