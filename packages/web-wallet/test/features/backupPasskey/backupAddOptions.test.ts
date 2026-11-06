// @vitest-environment node
/** The Passkeys sheet's backup options, from the page's own reads of its browser. */
import { KEPT_PASSKEY_API_KEY, SIGN_UP_SHEET_COPY } from "@obsidion/passkey-web"
import { afterEach, describe, expect, it, vi } from "vitest"
import { backupAddSheetOptions } from "../../../src/features/backupPasskey/backupAddOptions"
import { nativeCreate, onePasswordCreate } from "../../support/passkeyExtensionStubs"

const MAC_CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
const WINDOWS_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"

const browser = (userAgent: string, create: unknown = nativeCreate) =>
  vi.stubGlobal("navigator", { userAgent, credentials: { create } })
const ids = (reach: "unknown" | "no-hybrid" = "unknown") =>
  backupAddSheetOptions({ reach }).options.map((o) => o.id)

afterEach(() => vi.unstubAllGlobals())

describe("backupAddSheetOptions", () => {
  it("offers 1Password first and opens on it where its script answers the page", () => {
    browser(MAC_CHROME_UA, onePasswordCreate())
    expect(ids()[0]).toBe("1password")
    expect(backupAddSheetOptions({ reach: "unknown" }).selected).toBe("1password")
  })

  it("offers Proton Pass and opens on it where the page-start lock kept its wrapper", () => {
    browser(MAC_CHROME_UA)
    vi.stubGlobal(KEPT_PASSKEY_API_KEY, { create: () => null })
    expect(ids()).toContain("proton")
    expect(backupAddSheetOptions({ reach: "unknown" }).selected).toBe("proton")
  })

  it("opens on this computer, labeled for a Mac, with no extension or kept wrapper", () => {
    browser(MAC_CHROME_UA)
    const { options, selected } = backupAddSheetOptions({ reach: "unknown" })
    expect(selected).toBe("computer")
    expect(options.find((o) => o.id === "computer")?.label).toBe(
      SIGN_UP_SHEET_COPY.computer.macLabel,
    )
    expect(options.map((o) => o.id)).not.toContain("1password")
  })

  it("merges phone and key where the browser ignores hints, as every browser on Windows does", () => {
    browser(WINDOWS_CHROME_UA)
    expect(ids()).toEqual(["computer", "phone-or-key"])
    browser(MAC_CHROME_UA)
    expect(ids()).toEqual(["computer", "phone", "key"])
  })

  it("offers no phone where the probe found no hybrid transport", () => {
    browser(MAC_CHROME_UA)
    expect(ids("no-hybrid")).toEqual(["computer", "key"])
  })
})
