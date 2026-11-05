import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createGroupedNode, createNode } from "@obsidion/sdk"
import { desktopNodeProxyActive, desktopTorEnabled } from "./desktopBridge"

/** The wallet's node poll interval, over which one sync's per-group requests are spread. */
const NODE_SPREAD_MS = 5_000

/**
 * The wallet's client for the Aztec node at `url`. With Tor on in the Desktop build, each isolation
 * group's requests go to the launcher's `/svc/node` and travel on their own Tor circuit; otherwise
 * one plain client, since split requests from one IP only add load. The node and the group ride in
 * headers: Aztec's fetch errors carry the URL, and a group can name a tx or a tag.
 */
export function walletNode(url: string, apiKey?: string): AztecNode {
  // config/isolation.ts groupsIsolated(), inline: platform/ imports only platform/.
  const desktopBuild = import.meta.env.VITE_DESKTOP_BUILD === "true"
  if (!desktopBuild || !desktopTorEnabled() || !desktopNodeProxyActive())
    return createNode(url, apiKey)
  return createGroupedNode({
    clientFor: (group) =>
      createNode(`${globalThis.location.origin}/svc/node`, apiKey, undefined, {
        "X-Obsidion-Node-Upstream": url,
        "X-Obsidion-Node-Group": group,
      }),
    jitterMs: NODE_SPREAD_MS,
  })
}
