import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractService } from "@obsidion/contracts"
import { findLinkPayloads, LinkKind, linkSecret } from "../paylink/link/linkLocator.js"
import {
  decodeDoublerLocatorPayload,
  type DoublerLocatorPayload,
  type GameLinkKind,
} from "./doublerLinkCodec.js"
import type { DoublerLink } from "./types.js"

/** The full link of a game its creator kept the seed and locator payload of: no chain lookup. */
export async function doublerLinkOfSeed(
  seed: Uint8Array,
  locator: DoublerLocatorPayload,
  kind: GameLinkKind = LinkKind.Doubler,
): Promise<DoublerLink> {
  return { secret: await linkSecret(kind, seed), ...locator, seed }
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
  kind: GameLinkKind = LinkKind.Doubler,
): Promise<DoublerLink | undefined> {
  const secret = await linkSecret(kind, seed)
  for (const found of await findLinkPayloads(deps.node, deps.contractService, kind, seed)) {
    try {
      return decodeDoublerLocatorPayload(found.bytes, secret, seed, kind)
    } catch {
      continue
    }
  }
  return undefined
}
