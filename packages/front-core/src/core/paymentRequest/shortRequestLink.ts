import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  bytesToBase64Url,
  findLinkPayloads,
  LinkKind,
  type LinkLocatorClasses,
} from "@obsidion/sdk"

/**
 * The fragment a short request link stands for, or undefined until its announce tx lands. Only
 * what the link's key signed counts, so a link holder cannot redirect it.
 */
export async function resolveShortRequest(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  contractService: LinkLocatorClasses,
  seed: Uint8Array,
): Promise<string | undefined> {
  const [first] = await findLinkPayloads(node, contractService, LinkKind.Request, seed)
  return first && bytesToBase64Url(first.bytes)
}
