import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openHandoff, validateBridgeMessage } from "@obsidion/passkey-web"
import { FakePasskeyCeremony } from "../../passkey-web/test/support/fakePasskeyCeremony"
import {
  __setCeremonyForTests,
  __setPostureForTests,
  currentCampaignIdentity,
  selectCampaignIdentity,
} from "../src/registration/campaignAccount"
import { walletHandoffUrl } from "../src/registration/handoff"
import {
  __resetWalletHandoffForTests,
  openWalletHandoff,
  prepareWalletHandoff,
  withSealedMaterial,
} from "../src/registration/walletHandoff"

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

async function createPhoneIdentity() {
  __setCeremonyForTests(new FakePasskeyCeremony({ manager: "gpm", route: "local" }))
  __setPostureForTests("phone")
  return selectCampaignIdentity("create", "alice")
}

const doc = { cookie: "" }
const BASE = "https://wallet.example/claim/alice?entry=passkey"

beforeEach(() => {
  installLocalStorage()
  __resetWalletHandoffForTests()
  doc.cookie = ""
  vi.stubGlobal("document", doc)
  vi.stubGlobal("location", { protocol: "https:", hostname: "launch.zk.money" })
  vi.stubEnv("VITE_WALLET_URL", "https://wallet.zk.money")
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  __setCeremonyForTests(new FakePasskeyCeremony())
  __setPostureForTests(undefined)
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe("withSealedMaterial", () => {
  it("seals the identity: ciphertext in the fragment, key in a cookie on the shared domain", async () => {
    await createPhoneIdentity()
    const identity = currentCampaignIdentity()!
    await prepareWalletHandoff()
    const [base, fragment] = withSealedMaterial(BASE).split("#")
    expect(base).toBe(BASE)
    const [id, sealed] = new URLSearchParams(fragment).get("h")!.split(".")
    const cookie = new RegExp(
      `^__Secure-zkm_handoff_${id}=([^;]+); Path=/; Max-Age=600; SameSite=Strict; Domain=zk.money; Secure$`,
    ).exec(doc.cookie)
    expect(cookie).not.toBeNull()
    const verdict = validateBridgeMessage(await openHandoff(cookie![1], sealed), {
      rpId: "localhost",
    })
    expect(verdict.ok && verdict.message).toMatchObject({
      credentialId: identity.passkey.credentialId,
      pubkeyHex: identity.passkey.pubkeyHex,
      candidates: identity.candidates,
      derivedAt: identity.derivedAt,
    })
  })

  it("gives every click its own id, so overlapping tabs never share a cookie", async () => {
    await createPhoneIdentity()
    await prepareWalletHandoff()
    const idOf = (url: string) => new URLSearchParams(url.split("#")[1]).get("h")!.split(".")[0]
    expect(idOf(withSealedMaterial(BASE))).not.toBe(idOf(withSealedMaterial(BASE)))
  })

  it("leaves the link plain, setting no cookie, with no identity or before the seal lands", async () => {
    expect(withSealedMaterial(BASE)).toBe(BASE)
    await createPhoneIdentity()
    expect(withSealedMaterial(BASE)).toBe(BASE)
    expect(doc.cookie).toBe("")
  })

  it("leaves the link plain when the wallet shares no domain with this host", async () => {
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.example")
    await createPhoneIdentity()
    await prepareWalletHandoff()
    expect(withSealedMaterial(BASE)).toBe(BASE)
    expect(doc.cookie).toBe("")
  })
})

describe("openWalletHandoff", () => {
  it("opens the sealed link, and the plain one when sealing throws", async () => {
    await createPhoneIdentity()
    await prepareWalletHandoff()
    const opened: string[] = []
    openWalletHandoff("alice", false, (url) => void opened.push(url))
    expect(opened[0].startsWith(`${walletHandoffUrl("alice", false)}#h=`)).toBe(true)
    vi.stubGlobal("document", {
      set cookie(_: string) {
        throw new Error("blocked")
      },
    })
    openWalletHandoff("alice", false, (url) => void opened.push(url))
    expect(opened[1]).toBe(walletHandoffUrl("alice", false))
  })
})
