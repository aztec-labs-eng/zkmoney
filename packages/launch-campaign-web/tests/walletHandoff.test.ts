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
import type { ClaimDeparture } from "../src/lib/metrics"
import {
  __resetWalletHandoffForTests,
  openWalletHandoff,
  openWalletSignIn,
  prepareWalletHandoff,
  selectHandoffTransport,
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

async function createPhoneIdentity(handle = "alice") {
  __setCeremonyForTests(new FakePasskeyCeremony({ manager: "gpm", route: "local" }))
  __setPostureForTests("phone")
  return selectCampaignIdentity("create", handle)
}

/** The page's cookie jar: every assignment, in order. */
const writes: string[] = []
const doc = {
  get cookie() {
    return writes.join("; ")
  },
  set cookie(value: string) {
    writes.push(value)
  },
}
const BASE = "https://wallet.example/claim/alice?entry=passkey"
const DEPARTURE: ClaimDeparture = {
  trigger: "click",
  account: "new",
  screen: "granted",
  kind: "standard",
}

/** What the ping transport received, parsed, in the order the page did things. */
const sent: unknown[][] = []

beforeEach(() => {
  installLocalStorage()
  __resetWalletHandoffForTests()
  writes.length = 0
  sent.length = 0
  vi.stubGlobal("document", doc)
  vi.stubGlobal("location", { protocol: "https:", hostname: "launch.zk.money" })
  vi.stubEnv("VITE_WALLET_URL", "https://wallet.zk.money")
  // Offline: the ping transport records the request and answers; nothing leaves the process.
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    sent.push(["post", url, JSON.parse(String(init.body)), init.credentials])
    return Promise.resolve(new Response(null, { status: 204 }))
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  __setCeremonyForTests(new FakePasskeyCeremony())
  __setPostureForTests(undefined)
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe("selectHandoffTransport", () => {
  it("seals the identity: ciphertext in the fragment, key in a cookie on the shared domain", async () => {
    await createPhoneIdentity()
    const identity = currentCampaignIdentity()!
    await prepareWalletHandoff()
    const selected = selectHandoffTransport(BASE)
    expect(selected.transport).toBe("sealed")
    const [base, fragment] = selected.url.split("#")
    expect(base).toBe(BASE)
    const [id, sealed] = new URLSearchParams(fragment).get("h")!.split(".")
    expect(writes).toHaveLength(1)
    const cookie = new RegExp(
      `^__Secure-zkm_handoff_${id}=([^;]+); Path=/; Max-Age=600; SameSite=Strict; Domain=zk.money; Secure$`,
    ).exec(writes[0])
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
    expect(idOf(selectHandoffTransport(BASE).url)).not.toBe(idOf(selectHandoffTransport(BASE).url))
  })

  it("stays plain with no material when this page load derived no passkey", () => {
    expect(selectHandoffTransport(BASE)).toEqual({
      url: BASE,
      transport: "plain",
      plain_reason: "no_material",
    })
    expect(writes).toEqual([])
  })

  it("stays plain while the seal is still pending", async () => {
    await createPhoneIdentity()
    expect(selectHandoffTransport(BASE)).toEqual({
      url: BASE,
      transport: "plain",
      plain_reason: "seal_pending",
    })
    const sealing = prepareWalletHandoff()
    expect(selectHandoffTransport(BASE)).toMatchObject({ plain_reason: "seal_pending" })
    await sealing
    expect(selectHandoffTransport(BASE).transport).toBe("sealed")
  })

  it("stays plain when sealing failed, and a later identity is pending, not failed", async () => {
    await createPhoneIdentity()
    vi.spyOn(crypto.subtle, "encrypt").mockRejectedValueOnce(new Error("no WebCrypto"))
    await prepareWalletHandoff()
    expect(selectHandoffTransport(BASE)).toEqual({
      url: BASE,
      transport: "plain",
      plain_reason: "seal_failed",
    })
    await createPhoneIdentity("bob")
    expect(selectHandoffTransport(BASE)).toMatchObject({ plain_reason: "seal_pending" })
    expect(writes).toEqual([])
  })

  it("never lets a late seal of an earlier identity stand for the current one", async () => {
    await createPhoneIdentity()
    const earlier = prepareWalletHandoff()
    await createPhoneIdentity("bob")
    await earlier
    expect(selectHandoffTransport(BASE)).toMatchObject({ plain_reason: "seal_pending" })
    expect(writes).toEqual([])
  })

  it("stays plain when the wallet shares no domain with this host", async () => {
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.example")
    await createPhoneIdentity()
    await prepareWalletHandoff()
    expect(selectHandoffTransport(BASE)).toEqual({
      url: BASE,
      transport: "plain",
      plain_reason: "no_shared_domain",
    })
    expect(writes).toEqual([])
  })
})

describe("openWalletHandoff", () => {
  const open = (url: string) => void sent.push(["open", url])

  it("reports the sealed departure, then opens it: one seal, one cookie per click", async () => {
    await createPhoneIdentity()
    const encrypt = vi.spyOn(crypto.subtle, "encrypt")
    await prepareWalletHandoff()
    openWalletHandoff("alice", false, DEPARTURE, open)
    openWalletHandoff("alice", false, DEPARTURE, open)
    expect(encrypt).toHaveBeenCalledTimes(1)
    expect(writes).toHaveLength(2)
    expect(sent.map(([kind]) => kind)).toEqual(["post", "open", "post", "open"])
    const [, , body, credentials] = sent[0]
    expect(credentials).toBe("omit")
    expect(body).toEqual({
      event: "campaign_wallet_handoff",
      platform: "campaign-web",
      app_version: "1",
      props: { ...DEPARTURE, transport: "sealed" },
    })
    expect(String(sent[1][1]).startsWith(`${walletHandoffUrl("alice", false)}#h=`)).toBe(true)
  })

  it("reports a plain departure and why, and opens the plain link", () => {
    const auto: ClaimDeparture = { trigger: "auto", account: "existing", screen: "tag_reserved" }
    openWalletHandoff("alice", true, auto, open)
    expect(sent).toEqual([
      [
        "post",
        "https://wallet.staging.zk.money/svc/usage/events",
        {
          event: "campaign_wallet_handoff",
          platform: "campaign-web",
          app_version: "1",
          props: { ...auto, transport: "plain", plain_reason: "no_material" },
        },
        "omit",
      ],
      ["open", walletHandoffUrl("alice", true)],
    ])
  })

  it("opens the plain link and reports an error when sealing throws at the click", async () => {
    await createPhoneIdentity()
    await prepareWalletHandoff()
    vi.stubGlobal("document", {
      set cookie(_: string) {
        throw new Error("blocked")
      },
    })
    openWalletHandoff("alice", false, DEPARTURE, open)
    expect(sent[0][2]).toMatchObject({
      props: { ...DEPARTURE, transport: "plain", plain_reason: "error" },
    })
    expect(sent[1]).toEqual(["open", walletHandoffUrl("alice", false)])
  })

  it("puts nothing identifying in the report", async () => {
    await createPhoneIdentity()
    await prepareWalletHandoff()
    openWalletHandoff("alice", false, DEPARTURE, open)
    const body = JSON.stringify(sent[0][2])
    const url = String(sent[1][1])
    const [id, sealed] = new URLSearchParams(url.split("#")[1]).get("h")!.split(".")
    const identity = currentCampaignIdentity()!
    for (const secret of [
      "alice",
      id,
      sealed,
      writes[0].split(";")[0].split("=")[1],
      identity.passkey.credentialId,
      identity.passkey.pubkeyHex!,
      "wallet.zk.money",
      "#h=",
    ]) {
      expect(body).not.toContain(secret)
    }
    expect(Object.keys((sent[0][2] as { props: object }).props).sort()).toEqual(
      ["account", "kind", "screen", "transport", "trigger"].sort(),
    )
  })
})

describe("openWalletSignIn", () => {
  it("reports a plain sign-in, then opens the wallet's sign-in with the known tag", () => {
    const assigned: string[] = []
    vi.stubGlobal("window", { location: { assign: (url: string) => void assigned.push(url) } })
    openWalletSignIn("verified", "alice")
    openWalletSignIn("landing")
    expect(sent.map((entry) => (entry[2] as { props: object }).props)).toEqual([
      {
        trigger: "click",
        account: "existing",
        screen: "verified",
        transport: "plain",
        plain_reason: "sign_in",
      },
      {
        trigger: "click",
        account: "existing",
        screen: "landing",
        transport: "plain",
        plain_reason: "sign_in",
      },
    ])
    expect(assigned).toEqual([
      "https://wallet.zk.money/enter?handle=alice",
      "https://wallet.zk.money/enter",
    ])
    // A sign-in seals and writes nothing.
    expect(writes).toEqual([])
  })
})
