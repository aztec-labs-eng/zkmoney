import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readHandoffMaterial, validateHandoffMaterial } from "@obsidion/passkey-web"
import { FakePasskeyCeremony } from "../../passkey-web/test/support/fakePasskeyCeremony"
import {
  __setCeremonyForTests,
  __setPostureForTests,
  currentCampaignIdentity,
  selectCampaignIdentity,
} from "../src/registration/campaignAccount"
import {
  handoffMaterialFor,
  openWalletHandoff,
  walletHandoffUrl,
  type HandoffHost,
} from "../src/registration/handoff"

/** A browser stand-in: the wallet store's real write over the test's localStorage, one recorded open. */
function fakeHost(write?: HandoffHost["write"]) {
  const opened: string[] = []
  const order: string[] = []
  const written: unknown[] = []
  const host: HandoffHost = {
    open: (url) => {
      opened.push(url)
      order.push("open")
    },
    write: async (material) => {
      written.push(material)
      order.push("write")
      if (write) return write(material)
      localStorage.setItem("webwallet.handoff", JSON.stringify(material))
    },
  }
  return { host, opened, order, written }
}

function installLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  })
}

/** Admission answers "known" for one bootstrap address only; the siwe/reserve endpoints go unhit. */
function stubKnownAdmission(knownAddress: string): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:3000")
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })
      if (url.pathname === "/launch/api/admission/verify") {
        const { address } = JSON.parse(String(init?.body)) as { address: string }
        return address.toLowerCase() === knownAddress.toLowerCase()
          ? json({ status: "queued", queuePosition: 1 }, 200)
          : json({ statusCode: 404, statusMessage: "Unknown address" }, 404)
      }
      throw new Error(`unexpected fetch ${url.pathname}`)
    }),
  )
}

/** A create on a phone: a full identity with both candidate slots and a public key hint. */
async function createPhoneIdentity() {
  __setCeremonyForTests(new FakePasskeyCeremony({ manager: "gpm", route: "local" }))
  __setPostureForTests("phone")
  return selectCampaignIdentity("create", "alice")
}

/** A create on a security key from a laptop: the creation reports the key's transports. */
async function createKeyIdentity() {
  __setCeremonyForTests(
    new FakePasskeyCeremony({
      manager: "security-key",
      route: "cross-device",
      transports: ["usb"],
      backupEligible: false,
    }),
  )
  __setPostureForTests("laptop")
  return selectCampaignIdentity("create", "alice")
}

beforeEach(installLocalStorage)
afterEach(() => {
  vi.unstubAllGlobals()
  __setCeremonyForTests(new FakePasskeyCeremony())
  __setPostureForTests(undefined)
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe("openWalletHandoff", () => {
  it("leaves the ceremony's material in the wallet's store, then opens, in one task", async () => {
    const identity = await createPhoneIdentity()
    const { host, opened, order } = fakeHost()
    openWalletHandoff("alice", false, host)

    expect(order).toEqual(["write", "open"])
    expect(opened).toEqual([walletHandoffUrl("alice")])
    expect(readHandoffMaterial()).toEqual({
      v: 1,
      derivedAt: identity.derivedAt,
      rpId: "localhost",
      credentialId: identity.passkey.credentialId,
      pubkeyHex: `0x${identity.passkey.pubkeyHex}`,
      candidates: identity.candidates,
    })
  })

  it("writes what the shared validator accepts, both slots and nothing else", async () => {
    await createPhoneIdentity()
    const { host, written } = fakeHost()
    openWalletHandoff("alice", false, host)
    const [material] = written as Record<string, unknown>[]

    expect(validateHandoffMaterial(material, { rpId: "localhost" })).toMatchObject({ ok: true })
    expect(Object.keys(material).sort()).toEqual(
      ["candidates", "credentialId", "derivedAt", "pubkeyHex", "rpId", "v"].sort(),
    )
    expect(Object.keys(material.candidates as object).sort()).toEqual(["first", "second"])
  })

  it("writes a key's creation transports in the shared shape", async () => {
    await createKeyIdentity()
    const { host, written } = fakeHost()
    openWalletHandoff("alice", false, host)
    const [material] = written as Record<string, unknown>[]

    expect(material.transports).toEqual(["usb"])
    expect(validateHandoffMaterial(material, { rpId: "localhost" })).toMatchObject({
      ok: true,
      material: { transports: ["usb"] },
    })
  })

  it("still opens the wallet when the write itself fails", async () => {
    await createPhoneIdentity()
    const { host, opened } = fakeHost(async () => {
      throw new DOMException("quota", "QuotaExceededError")
    })
    expect(() => openWalletHandoff("alice", false, host)).not.toThrow()
    await Promise.resolve()
    expect(opened).toEqual([walletHandoffUrl("alice")])
  })

  it("opens the wallet as before on a page with no identity, writing nothing", () => {
    const { host, opened, written } = fakeHost()
    openWalletHandoff("alice", false, host)
    expect(written).toEqual([])
    expect(opened).toEqual([walletHandoffUrl("alice")])
    expect(readHandoffMaterial()).toBeNull()
  })

  it("writes nothing for a passkey whose public key this browser never saw", async () => {
    // Create to seed the credential, then forget the stored hint so the later assertion carries no
    // public key — the credential was, in effect, made elsewhere.
    const created = await createPhoneIdentity()
    localStorage.removeItem("lcw.passkey-hint")
    stubKnownAdmission(created.address)
    __setPostureForTests("phone")
    const entered = await selectCampaignIdentity("passkey", "alice")
    expect(entered.address).toBe(created.address)
    expect(entered.passkey.pubkeyHex).toBeUndefined()
    expect(handoffMaterialFor(entered)).toBeNull()

    const { host, opened, written } = fakeHost()
    openWalletHandoff("alice", false, host)
    expect(written).toEqual([])
    expect(opened).toHaveLength(1)
  })

  it("never puts the key in the hand-off URL", async () => {
    await createPhoneIdentity()
    const msk = currentCampaignIdentity()!.candidates.first!
    expect(walletHandoffUrl("alice", true)).not.toContain(msk.slice(2))
  })
})
