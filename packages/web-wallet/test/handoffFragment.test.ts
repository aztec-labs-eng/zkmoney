/**
 * The sealed hand-off's wallet half: the fragment leaves the URL, the key cookie is cleared on
 * read, and only a tab the campaign opened writes material that opens under the key and validates.
 */
import { describe, expect, it, vi } from "vitest"
import { sealHandoff } from "@obsidion/passkey-web"
import { receiveHandoffFragment, takeHandoffFragment } from "../src/bridge/fragment"

const CAMPAIGN = "https://launch.zk.money"
const env = { campaignUrl: CAMPAIGN, rpId: "localhost" }
const message = {
  v: 1,
  type: "handoff-material",
  nonce: "n-1",
  derivedAt: 1757000000000,
  rpId: "localhost",
  credentialId: "AbCdEfGhIjKlMnOpQrStUv",
  pubkeyHex: "ab".repeat(64),
  candidates: { first: `0x${"11".repeat(32)}` },
}

/** The wallet tab's document: the cookie jar it sees, who opened it, and every cookie it writes. */
function walletDoc(key: string | null, referrer = `${CAMPAIGN}/`) {
  const written: string[] = []
  const doc = {
    get cookie() {
      return key ? `other=1; __Secure-zkm_handoff=${key}` : "other=1"
    },
    set cookie(value: string) {
      written.push(value)
    },
    referrer,
    location: { protocol: "https:", hostname: "wallet.zk.money" },
  } as unknown as Document
  return { doc, written }
}

describe("takeHandoffFragment", () => {
  it("strips the fragment and returns the ciphertext; leaves other URLs alone", () => {
    history.replaceState(null, "", "/claim/alice?entry=passkey#h=abc")
    expect(takeHandoffFragment()).toBe("abc")
    expect(location.pathname + location.search + location.hash).toBe("/claim/alice?entry=passkey")
    history.replaceState(null, "", "/link#secret")
    expect(takeHandoffFragment()).toBeNull()
    expect(location.hash).toBe("#secret")
  })
})

describe("receiveHandoffFragment", () => {
  it("writes the material the key opens and clears the cookie", async () => {
    const { key, sealed } = await sealHandoff(message)
    const { doc, written } = walletDoc(key)
    const write = vi.fn(async () => {})
    expect(await receiveHandoffFragment(sealed, env, doc, write)).toBe(true)
    expect(written).toEqual([
      "__Secure-zkm_handoff=; Path=/; Max-Age=0; SameSite=Strict; Domain=zk.money; Secure",
    ])
    expect(write).toHaveBeenCalledWith({
      v: 1,
      derivedAt: message.derivedAt,
      rpId: "localhost",
      credentialId: message.credentialId,
      pubkeyHex: `0x${message.pubkeyHex}`,
      candidates: message.candidates,
    })
  })

  it("refuses a tab another host opened, and still clears the cookie", async () => {
    const { key, sealed } = await sealHandoff(message)
    for (const referrer of ["https://evil.zk.money/", ""]) {
      const { doc, written } = walletDoc(key, referrer)
      const write = vi.fn(async () => {})
      expect(await receiveHandoffFragment(sealed, env, doc, write), referrer).toBe(false)
      expect(written).toHaveLength(1)
      expect(write).not.toHaveBeenCalled()
    }
  })

  it("writes nothing for no key, a wrong key, another RP, or no campaign", async () => {
    const { sealed } = await sealHandoff(message)
    const other = await sealHandoff({ ...message, rpId: "wallet.example" })
    const wrongKey = (await sealHandoff(message)).key
    const write = vi.fn(async () => {})
    expect(await receiveHandoffFragment(sealed, env, walletDoc(null).doc, write)).toBe(false)
    expect(await receiveHandoffFragment(sealed, env, walletDoc(wrongKey).doc, write)).toBe(false)
    expect(await receiveHandoffFragment(other.sealed, env, walletDoc(other.key).doc, write)).toBe(
      false,
    )
    expect(
      await receiveHandoffFragment(
        sealed,
        { ...env, campaignUrl: "" },
        walletDoc(wrongKey).doc,
        write,
      ),
    ).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
})
