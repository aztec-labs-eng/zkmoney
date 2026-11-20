import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractService } from "@obsidion/contracts"
import { findLinkPayloads, LinkKind, linkSecret } from "../paylink/link/linkLocator.js"
import { decodeDoublerLocatorPayload, type DoublerLocatorPayload } from "./doublerLinkCodec.js"
import type { DoublerLink } from "./types.js"

/** The full link of a game its creator kept the seed and locator payload of: no chain lookup. */
export async function doublerLinkOfSeed(
  seed: Uint8Array,
  locator: DoublerLocatorPayload,
): Promise<DoublerLink> {
  return { secret: await linkSecret(LinkKind.Doubler, seed), ...locator, seed }
}

/**
 * The link a short doubler link's seed stands for: the oldest payload under its tag that the link's
 * key signed. Undefined until the announcing tx lands.
 */
export async function resolveShortDoubler(
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService: Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">
  },
  seed: Uint8Array,
): Promise<DoublerLink | undefined> {
  const secret = await linkSecret(LinkKind.Doubler, seed)
  for (const found of await findLinkPayloads(
    deps.node,
    deps.contractService,
    LinkKind.Doubler,
    seed,
  )) {
    try {
      return decodeDoublerLocatorPayload(found.bytes, secret, seed)
    } catch {
      continue
    }
  }
  return undefined
}
