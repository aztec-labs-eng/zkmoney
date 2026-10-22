import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { linkTag, sealLinkPayload } from "../linkLocator/linkLocator.js"
import { linkEscrow } from "./paylinkEscrow.js"
import { encodePaylinkInline, encodePaylinkLocatorPayload } from "./paylinkInlineCodec.js"
import { deriveDeterministicPaylinkKeys } from "./paylinkKeys.js"
import { resolveShortPaylink } from "./shortPaylink.js"
import type { PaylinkParams } from "../PaylinkService.js"

const DIRECT = DEFAULT_CONTRACTS.paylinkDirect

async function contractService() {
  const artifact = await getHardcodedArtifact(DIRECT)
  const locator = await getHardcodedArtifact(DEFAULT_CONTRACTS.linkLocator)
  const { id } = await getContractClassFromArtifact(artifact)
  const { id: locatorId } = await getContractClassFromArtifact(locator)
  const isLocator = (name: string) => name === DEFAULT_CONTRACTS.linkLocator
  return {
    getArtifactForClass: async (_: string, name: string) => (isLocator(name) ? locator : artifact),
    getKnownClassIds: async (name: string) => [(isLocator(name) ? locatorId : id).toString()],
    classId: id,
  }
}

async function shortLink(): Promise<{ params: PaylinkParams; seed: Uint8Array }> {
  const service = await contractService()
  const keys = await deriveDeterministicPaylinkKeys(Fr.random(), 20_700, 0, DIRECT)
  const params: PaylinkParams = {
    secret: keys.secretKey,
    paylinkType: DIRECT,
    fallbackKeyHash: keys.fallbackKeyHash,
    classId: service.classId,
    chainId: 31337,
    rollupVersion: 1,
    seed: keys.seed,
  }
  return { params, seed: keys.seed! }
}

/** A node holding `payloads` under the link's tag, each in a tx with `nullifiers`. */
async function nodeWith(
  secret: Fr,
  logs: { payload: Uint8Array; nullifiers: Fr[] }[],
): Promise<Pick<AztecNode, "getPrivateLogsByTags">> {
  const tag = await linkTag(secret)
  const sealed = await Promise.all(
    logs.map(async ({ payload, nullifiers }, i) => ({
      logData: [tag, ...(await sealLinkPayload(secret, payload))],
      txHash: { toString: () => `0x${i}` },
      blockNumber: i + 1,
      nullifiers,
    })),
  )
  return { getPrivateLogsByTags: async () => [sealed] } as never
}

describe("resolveShortPaylink", () => {
  it("returns the link whose escrow the announcing tx initialized", async () => {
    const service = await contractService()
    const { params, seed } = await shortLink()
    const { instance } = await linkEscrow(service, params)
    const init = await computeSiloedPrivateInitializationNullifier(
      instance.address,
      instance.initializationHash,
    )
    const node = await nodeWith(params.secret, [
      {
        payload: encodePaylinkLocatorPayload({ ...params, fallbackKeyHash: Fr.random() }),
        nullifiers: [init],
      },
      { payload: encodePaylinkLocatorPayload(params), nullifiers: [Fr.random(), init] },
    ])
    const resolved = await resolveShortPaylink({ node, contractService: service }, seed)
    expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(params))
  })

  it("ignores an announcement whose tx never initialized the escrow", async () => {
    const service = await contractService()
    const { params, seed } = await shortLink()
    const node = await nodeWith(params.secret, [
      { payload: encodePaylinkLocatorPayload(params), nullifiers: [Fr.random()] },
    ])
    expect(await resolveShortPaylink({ node, contractService: service }, seed)).toBeUndefined()
  })

  it("is undefined before the create tx lands", async () => {
    const service = await contractService()
    const { params, seed } = await shortLink()
    const node = await nodeWith(params.secret, [])
    expect(await resolveShortPaylink({ node, contractService: service }, seed)).toBeUndefined()
  })
})
