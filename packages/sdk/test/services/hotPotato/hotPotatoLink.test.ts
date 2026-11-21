import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  decodeDoublerInline,
  encodeDoublerInline,
  encodeDoublerLocatorPayload,
} from "../../../src/services/doubler/doublerLinkCodec.js"
import {
  decodeHotPotatoInline,
  decodeHotPotatoLocatorPayload,
  encodeHotPotatoInline,
  encodeHotPotatoLocatorPayload,
  hotPotatoLinkOfSeed,
  resolveShortHotPotato,
} from "../../../src/services/hotPotato/hotPotatoLink.js"
import type { HotPotatoLink } from "../../../src/services/hotPotato/types.js"
import {
  decodeLinkFragment,
  encodeLinkFragment,
  type LinkKey,
  LinkKind,
  linkSecret,
  linkTag,
  randomLinkKey,
  sealLinkPayload,
} from "../../../src/services/paylink/link/linkLocator.js"

const INVALID = expect.objectContaining({ code: "hotPotato.invalidLink" })
const INVALID_DOUBLER = expect.objectContaining({ code: "doubler.invalidLink" })
const SEED = Uint8Array.from({ length: 16 }, (_, i) => 16 - i)

function makeLink(overrides: Partial<HotPotatoLink> = {}): HotPotatoLink {
  return {
    secret: Fr.random(),
    classId: Fr.random(),
    chainId: 11155111,
    rollupVersion: 4127419662,
    ...overrides,
  }
}

const locator = (link: HotPotatoLink) => ({
  classId: link.classId,
  chainId: link.chainId,
  rollupVersion: link.rollupVersion,
})

describe("hot potato link codec", () => {
  it("round-trips a full link, with and without its seed", () => {
    for (const link of [makeLink(), makeLink({ seed: SEED })]) {
      const back = decodeHotPotatoInline(encodeHotPotatoInline(link))
      expect(back.secret.equals(link.secret)).toBe(true)
      expect(back.classId.equals(link.classId)).toBe(true)
      expect(back.chainId).toBe(link.chainId)
      expect(back.rollupVersion).toBe(link.rollupVersion)
      expect(back.seed).toEqual(link.seed)
    }
  })

  it("never reads a doubler link as a hot potato, nor the other way round", () => {
    const link = makeLink()
    expect(() => decodeHotPotatoInline(encodeDoublerInline(link))).toThrow(INVALID)
    expect(() => decodeDoublerInline(encodeHotPotatoInline(link))).toThrow(INVALID_DOUBLER)
  })

  it("refuses garbage", () => {
    expect(() => decodeHotPotatoInline("not-a-link")).toThrow(INVALID)
    expect(() => decodeHotPotatoInline("")).toThrow(INVALID)
  })

  it("reads its locator payload, and refuses a doubler's", () => {
    const link = makeLink()
    const secret = Fr.random()
    const bytes = encodeHotPotatoLocatorPayload(locator(link))
    const back = decodeHotPotatoLocatorPayload(bytes, secret, SEED)
    expect(back.secret.equals(secret)).toBe(true)
    expect(back.classId.equals(link.classId)).toBe(true)
    expect(back.seed).toEqual(SEED)
    expect(() =>
      decodeHotPotatoLocatorPayload(encodeDoublerLocatorPayload(locator(link)), secret, SEED),
    ).toThrow(INVALID)
  })
})

describe("hot potato short link", () => {
  it("is a short fragment of its own kind", () => {
    const decoded = decodeLinkFragment(encodeLinkFragment(LinkKind.HotPotato, SEED))
    expect(decoded?.kind).toBe(LinkKind.HotPotato)
    expect(decoded?.seed).toEqual(SEED)
  })

  it("derives a secret no doubler link with the same seed has", async () => {
    const link = await hotPotatoLinkOfSeed(SEED, locator(makeLink()))
    expect(link.secret.equals(await linkSecret(LinkKind.HotPotato, SEED))).toBe(true)
    expect(link.secret.equals(await linkSecret(LinkKind.Doubler, SEED))).toBe(false)
  })

  it("resolves the link its key announced, skipping a doubler payload under its tag", async () => {
    const key = randomLinkKey()
    const link = makeLink()
    const node = await nodeWith(key, [
      encodeDoublerLocatorPayload({ ...locator(link), chainId: 1 }),
      encodeHotPotatoLocatorPayload(locator(link)),
    ])
    const resolved = await resolveShortHotPotato(
      { node, contractService: await locatorClasses() },
      key.seed,
    )
    const secret = await linkSecret(LinkKind.HotPotato, key.seed)
    expect(resolved && encodeHotPotatoInline(resolved)).toBe(
      encodeHotPotatoInline({ ...locator(link), secret, seed: key.seed }),
    )
  })

  it("is undefined before the announcing tx lands", async () => {
    const key = randomLinkKey()
    const node = await nodeWith(key, [])
    expect(
      await resolveShortHotPotato({ node, contractService: await locatorClasses() }, key.seed),
    ).toBeUndefined()
  })
})

async function locatorClasses() {
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.linkLocator)
  const { id } = await getContractClassFromArtifact(artifact)
  return {
    getArtifactForClass: async () => artifact,
    getKnownClassIds: async () => [id.toString()],
  }
}

/** A node holding each payload under the hot potato link's tag, signed by the link's key. */
async function nodeWith(
  key: LinkKey,
  payloads: Uint8Array[],
): Promise<Pick<AztecNode, "getPrivateLogsByTags">> {
  const tag = await linkTag(await linkSecret(LinkKind.HotPotato, key.seed))
  const sealed = payloads.map((payload, i) => ({
    logData: [tag, ...sealLinkPayload(LinkKind.HotPotato, key, payload)],
    txHash: { toString: () => `0x${i}` },
    blockNumber: i + 1,
    nullifiers: [],
  }))
  return { getPrivateLogsByTags: async () => [sealed] } as never
}
