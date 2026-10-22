import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import {
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from "@aztec/stdlib/contract"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  bundledLinkLocator,
  bytesToBase64Url,
  decodeLinkFragment,
  encodeLinkFragment,
  LINK_SEED_BYTES,
  LinkKind,
  linkLocatorAddresses,
  linkSecret,
  MAX_LINK_PAYLOAD_BYTES,
  openLinkPayload,
  sealLinkPayload,
  shortLinksEnabled,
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

/** A contract service whose locator has the bundled class and a retired one; `served` is the profile's row. */
async function locatorService(served: () => string | undefined = () => undefined) {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.linkLocator)
  const { id } = await getContractClassFromArtifact(artifact)
  return {
    artifact,
    getArtifactForClass: async () => artifact,
    getKnownClassIds: async () => [id.toString(), Fr.random().toString()],
    getConfiguredClassId: served,
  }
}

describe("LinkLocator classes", () => {
  it("looks under every class the locator has had, the bundled instance first", async () => {
    const service = await locatorService()
    const bundled = await getContractInstanceFromInstantiationParams(service.artifact, {
      salt: new Fr(0n),
    })
    const addresses = await linkLocatorAddresses(service)
    expect(addresses).toHaveLength(2)
    expect(addresses[0]!.equals(bundled.address)).toBe(true)
    expect(addresses[1]!.equals(bundled.address)).toBe(false)
  })

  it("reads the bundled instance alone with no contract service", async () => {
    const [bundled] = await linkLocatorAddresses(await locatorService())
    const addresses = await linkLocatorAddresses(bundledLinkLocator)
    expect(addresses).toHaveLength(1)
    expect(addresses[0]!.equals(bundled!)).toBe(true)
  })

  it("announces only on a deployment that states a locator", async () => {
    expect(await shortLinksEnabled(await locatorService())).toBe(true)
    const missing = await locatorService(() => {
      throw new Error("states no class id")
    })
    expect(await shortLinksEnabled(missing)).toBe(false)
  })
})
