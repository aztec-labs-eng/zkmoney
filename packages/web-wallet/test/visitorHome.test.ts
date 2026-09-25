import { beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { PendingRegistrationStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import { visitorHomeUrl } from "../src/features/onboarding/visitorHome"
import { saveWalletIdentity } from "../src/features/identity/walletIdentity"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"

const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const at = (pathname: string, search = "") => ({ pathname, search })

function record(): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: `0x${"77".repeat(32)}` as Hex,
    l2Address: `0x${"cd".repeat(32)}` as Hex,
    l1ChainId: 11155111,
    sipaAddress: "0x00000000000000000000000000000000000000c3" as Address,
    fee: "1",
    beneficiary: "0x00000000000000000000000000000000000000b5",
    depositToken: "0x00000000000000000000000000000000000000d4" as Address,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: Date.now(),
  }
}

describe("the root, for a visitor", () => {
  beforeEach(() => {
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
  })

  it("sends a bare visit with no wallet on this browser to the campaign's landing, query kept", async () => {
    expect(await visitorHomeUrl(at("/"), "/launch")).toBe("/launch/")
    expect(await visitorHomeUrl(at("/", "?ref=k7mv2xq"), "/launch")).toBe("/launch/?ref=k7mv2xq")
    expect(await visitorHomeUrl(at("/"), "https://wallet.zk.money/launch")).toBe(
      "https://wallet.zk.money/launch/",
    )
  })

  it("keeps every other path, and a build with no campaign, for the wallet", async () => {
    expect(await visitorHomeUrl(at("/claim"), "/launch")).toBeNull()
    expect(await visitorHomeUrl(at("/enter", "?campaign=x"), "/launch")).toBeNull()
    expect(await visitorHomeUrl(at("/"), "")).toBeNull()
  })

  it("keeps a visit one of the wallet's own flows reads", async () => {
    for (const search of [
      "?demo=fresh",
      "?resume=1",
      "?recovery=1",
      "?entry=passkey",
      "?campaign=x",
    ]) {
      expect(await visitorHomeUrl(at("/", search), "/launch"), search).toBeNull()
    }
  })

  it("keeps a browser that holds a wallet, named or not", async () => {
    saveWalletIdentity({ address: `0x${"ab".repeat(32)}`, claimedAt: 1 })
    expect(await visitorHomeUrl(at("/"), "/launch")).toBeNull()
  })

  it("keeps a registration in flight, which resumes on its pending step", async () => {
    const pending = PendingRegistrationStore.get(webStorage)
    await pending.load()
    await pending.upsert(ACCOUNT, {}, record())
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    expect(await visitorHomeUrl(at("/"), "/launch")).toBeNull()
  })
})
