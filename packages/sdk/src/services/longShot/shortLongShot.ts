import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { ContractService } from "@obsidion/contracts"
import { findLinkPayloads, LinkKind, linkSecret } from "../paylink/link/linkLocator.js"
import { decodeLongShotLocatorPayload, type LongShotLocatorPayload } from "./longShotLinkCodec.js"
import type { LongShotLink } from "./types.js"

/** The full link of a game its creator kept the seed and locator payload of: no chain lookup. */
export async function longShotLinkOfSeed(
  seed: Uint8Array,
  locator: LongShotLocatorPayload,
): Promise<LongShotLink> {
  return { secret: await linkSecret(LinkKind.LongShot, seed), ...locator, seed }
}

/**
 * The link a short Long shot link's seed stands for: the oldest payload under its tag that the link's key signed.
 * Undefined until the announcing tx lands.
 */
export async function resolveShortLongShot(
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService: Pick<ContractService, "getArtifactForClass" | "getKnownClassIds">
  },
  seed: Uint8Array,
): Promise<LongShotLink | undefined> {
  const secret = await linkSecret(LinkKind.LongShot, seed)
  for (const found of await findLinkPayloads(
    deps.node,
    deps.contractService,
    LinkKind.LongShot,
    seed,
  )) {
    try {
      return decodeLongShotLocatorPayload(found.bytes, secret, seed)
    } catch {
      continue
    }
  }
  return undefined
}
