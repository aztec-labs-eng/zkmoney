// @vitest-environment node
/** The PRF salts every ceremony sends, against the fixture the sdk's contextualization is pinned to. */
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { MSK_PRF_SALT } from "@obsidion/core/constants"
import { afterEach, describe, expect, it, vi } from "vitest"
import { bytesToHex } from "../../../../src/platform/auth/passkey/ceremony/bytes.js"
import { contextualize, prfSalts } from "../../../../src/platform/auth/passkey/derivation.js"

const fixture = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../../test/fixtures/mskPrfParity.json",
    ),
    "utf8",
  ),
) as { saltHex: string; contextualizedSaltHex: string }

describe("contextualize", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("hands the fixture's salt and its K(C) to every ceremony", async () => {
    expect(bytesToHex(MSK_PRF_SALT)).toBe(fixture.saltHex)
    const salts = await prfSalts()
    expect(salts.prfFirstSalt).toBe(MSK_PRF_SALT)
    expect(bytesToHex(salts.prfSecondSalt)).toBe(fixture.contextualizedSaltHex)
  })

  it("rejects with a clear error where WebCrypto is missing", async () => {
    vi.stubGlobal("crypto", {})
    await expect(contextualize(MSK_PRF_SALT)).rejects.toThrow(/crypto\.subtle/)
    await expect(prfSalts()).rejects.toThrow(/crypto\.subtle/)
  })
})
