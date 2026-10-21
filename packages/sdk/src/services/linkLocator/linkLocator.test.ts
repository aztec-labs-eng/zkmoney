import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { getLinkLocatorArtifact } from "@obsidion/contracts"
import {
  bytesToBase64Url,
  decodeLinkFragment,
  encodeLinkFragment,
  LINK_LOCATOR_CLASS_IDS,
  LINK_SEED_BYTES,
  LinkKind,
  linkLocatorAddresses,
  linkSecret,
  MAX_LINK_PAYLOAD_BYTES,
  openLinkPayload,
  sealLinkPayload,
} from "./linkLocator.js"

const seed = Uint8Array.from({ length: LINK_SEED_BYTES }, (_, i) => i + 1)

describe("link payloads", () => {
  it("round-trips under the same secret", async () => {
    const secret = await linkSecret(LinkKind.Paylink, seed)
    const bytes = new TextEncoder().encode("a synthetic payload")
    const sealed = await sealLinkPayload(secret, bytes)
    expect(sealed).toHaveLength(15)
    expect(await openLinkPayload(secret, sealed)).toEqual(bytes)
  })

  it("round-trips an empty and a full payload", async () => {
    const secret = await linkSecret(LinkKind.Request, seed)
    for (const length of [0, MAX_LINK_PAYLOAD_BYTES]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 7) % 256)
      expect(await openLinkPayload(secret, await sealLinkPayload(secret, bytes))).toEqual(bytes)
    }
  })

  it("refuses a payload over the log's capacity", async () => {
    const secret = await linkSecret(LinkKind.Request, seed)
    await expect(
      sealLinkPayload(secret, new Uint8Array(MAX_LINK_PAYLOAD_BYTES + 1)),
    ).rejects.toThrow()
  })

  it("opens nothing under another secret", async () => {
    const sealed = await sealLinkPayload(
      await linkSecret(LinkKind.Paylink, seed),
      new TextEncoder().encode("a synthetic payload"),
    )
    expect(await openLinkPayload(await linkSecret(LinkKind.Request, seed), sealed)).toBeUndefined()
    expect(await openLinkPayload(Fr.random(), sealed)).toBeUndefined()
  })

  it("gives each kind its own secret", async () => {
    const paylink = await linkSecret(LinkKind.Paylink, seed)
    const request = await linkSecret(LinkKind.Request, seed)
    expect(paylink.equals(request)).toBe(false)
  })
})

describe("link fragments", () => {
  it("round-trips kind and seed in 23 characters", () => {
    const fragment = encodeLinkFragment(LinkKind.Request, seed)
    expect(fragment).toHaveLength(23)
    expect(decodeLinkFragment(fragment)).toEqual({ kind: LinkKind.Request, seed })
  })

  it("rejects other fragments", () => {
    expect(decodeLinkFragment("")).toBeUndefined()
    expect(decodeLinkFragment("not a fragment!")).toBeUndefined()
    expect(decodeLinkFragment(bytesToBase64Url(Uint8Array.from([9, ...seed])))).toBeUndefined()
    expect(decodeLinkFragment(bytesToBase64Url(Uint8Array.from([1, ...seed, 0])))).toBeUndefined()
  })
})

describe("LinkLocator class", () => {
  it("lists the bundled artifact's class first", async () => {
    const { id } = await getContractClassFromArtifact(await getLinkLocatorArtifact())
    expect(LINK_LOCATOR_CLASS_IDS[0]).toBe(id.toString())
  })

  it("derives one address per listed class", async () => {
    expect(await linkLocatorAddresses()).toHaveLength(LINK_LOCATOR_CLASS_IDS.length)
  })
})
