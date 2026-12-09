import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  type LinkKey,
  LinkKind,
  linkSecret,
  linkTag,
  randomLinkKey,
  sealLinkPayload,
} from "../../../src/services/paylink/link/linkLocator.js"
import {
  encodeDoublerInline,
  encodeDoublerLocatorPayload,
} from "../../../src/services/doubler/doublerLinkCodec.js"
import { resolveShortDoubler } from "../../../src/services/doubler/shortDoubler.js"

async function locatorClasses() {
  const locator = await getHardcodedArtifact(DEFAULT_CONTRACTS.linkLocator)
  const { id } = await getContractClassFromArtifact(locator)
  return {
    getArtifactForClass: async () => locator,
    getKnownClassIds: async () => [id.toString()],
  }
}

/** A node holding each payload under the link's tag, signed by `signer` or the link's own key. */
async function nodeWith(
  key: LinkKey,
  logs: { payload: Uint8Array; signer?: LinkKey }[],
): Promise<Pick<AztecNode, "getPrivateLogsByTags">> {
  const tag = await linkTag(await linkSecret(LinkKind.Doubler, key.seed))
  const sealed = logs.map(({ payload, signer }, i) => ({
    logData: [tag, ...sealLinkPayload(LinkKind.Doubler, signer ?? key, payload)],
    txHash: { toString: () => `0x${i}` },
    blockNumber: i + 1,
    nullifiers: [],
  }))
  return { getPrivateLogsByTags: async () => [sealed] } as never
}

describe("resolveShortDoubler", () => {
  it("returns the oldest link the link's key signed, with the secret its seed gives", async () => {
    const key = randomLinkKey()
    const link = { classId: Fr.random(), chainId: 31337, rollupVersion: 1 }
    const forger = { secretKey: randomLinkKey().secretKey, seed: key.seed }
    const node = await nodeWith(key, [
      { payload: encodeDoublerLocatorPayload({ ...link, chainId: 1 }), signer: forger },
      { payload: encodeDoublerLocatorPayload(link) },
      { payload: encodeDoublerLocatorPayload({ ...link, rollupVersion: 2 }) },
    ])
    const resolved = await resolveShortDoubler(
      { node, contractService: await locatorClasses() },
      key.seed,
    )
    const secret = await linkSecret(LinkKind.Doubler, key.seed)
    expect(resolved && encodeDoublerInline(resolved)).toBe(
      encodeDoublerInline({ ...link, secret, seed: key.seed }),
    )
  })

  it("is undefined before the announcing tx lands", async () => {
    const key = randomLinkKey()
    const node = await nodeWith(key, [])
    expect(
      await resolveShortDoubler({ node, contractService: await locatorClasses() }, key.seed),
    ).toBeUndefined()
  })
})
