import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createGroupedNode, createNode } from "@obsidion/sdk"
import { desktopNodeProxyActive, desktopTorEnabled } from "./desktopBridge"

const NODE_PROXY_PATH = "/svc/node"
/** The wallet's node poll interval, over which one sync's per-group requests are spread. */
const NODE_SPREAD_MS = 5_000

/**
 * The wallet's client for the Aztec node at `url`. With Tor on in the Desktop build, each isolation
 * group's requests go to the launcher's `/svc/node/<group>`, which gives the group its own Tor
 * circuit; otherwise one plain client, since split requests from one IP only add load.
 */
export function walletNode(url: string, apiKey?: string): AztecNode {
  // config/isolation.ts groupsIsolated(), inline: platform/ imports only platform/.
  const desktopBuild = import.meta.env.VITE_DESKTOP_BUILD === "true"
  if (!desktopBuild || !desktopTorEnabled() || !desktopNodeProxyActive())
    return createNode(url, apiKey)
  const proxy = `${globalThis.location.origin}${NODE_PROXY_PATH}`
  return createGroupedNode({
    clientFor: (group) =>
      createNode(proxy, apiKey, undefined, {
        path: `/${group}`,
        headers: { "X-Obsidion-Node-Upstream": url },
      }),
    jitterMs: NODE_SPREAD_MS,
  })
}
