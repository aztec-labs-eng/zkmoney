// @vitest-environment node
import {
  BACKUP_REFUSAL_KINDS,
  BackupPasskeyRefusedError,
  markPasskeyWritten,
  parseUserAgent,
  PROTON_PASS,
  WINDOWS_HELLO,
} from "@obsidion/passkey-web"
import { describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({}))

const { errorLine } = await import("../../../src/features/backupPasskey/BackupPasskeyPanel")
const { LeftoverPasskeyError } = await import(
  "../../../src/features/backupPasskey/backupPasskeyAdd"
)
const { panelCopy } = await import("../../../src/features/backupPasskey/backupPasskeyCopy")

const leftover = "stays on your device"
const count = (line: string) => line.split(leftover).length - 1
const IPHONE = parseUserAgent({
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like " +
    "Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
})

describe("errorLine", () => {
  it("adds the leftover line once when a passkey was written before the failure", () => {
    const declined = markPasskeyWritten(new DOMException("closed", "NotAllowedError"))
    expect(errorLine(declined)).toContain("closed or timed out")
    expect(count(errorLine(declined))).toBe(1)
    expect(count(errorLine(new LeftoverPasskeyError(declined)))).toBe(1)
    expect(count(errorLine(new LeftoverPasskeyError(new Error("seal broke"))))).toBe(1)
  })

  it("leaves the leftover line out when nothing was written", () => {
    expect(count(errorLine(new DOMException("closed", "NotAllowedError")))).toBe(0)
    expect(count(errorLine(new Error("rpc")))).toBe(0)
  })

  it("says why a passkey can't be a backup, in the refusal's own words", () => {
    for (const kind of BACKUP_REFUSAL_KINDS) {
      const refusal = markPasskeyWritten(new BackupPasskeyRefusedError(kind))
      expect(errorLine(refusal)).toBe([refusal.message, panelCopy.leftoverPasskey].join(" "))
      expect(errorLine(new LeftoverPasskeyError(refusal))).toBe(errorLine(refusal))
    }
  })

  it("keeps a refusal's own removal advice instead of the generic leftover line", () => {
    for (const refusal of [
      new BackupPasskeyRefusedError("no-prf", { providerName: WINDOWS_HELLO }),
      new BackupPasskeyRefusedError("provider", { providerName: PROTON_PASS, userAgent: IPHONE }),
    ]) {
      expect(errorLine(markPasskeyWritten(refusal))).toBe(refusal.message)
    }
  })

  it("ends a line with a full stop before the leftover line", () => {
    expect(errorLine(markPasskeyWritten(new Error("rpc")))).toBe(
      `${panelCopy.unverifiable}. ${panelCopy.leftoverPasskey}`,
    )
  })
})
