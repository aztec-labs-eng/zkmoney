/**
 * Which Aztec generation each node the page's config names runs: the active node's and every
 * source rollup's, each asked once for the page's lifetime.
 */
import { toFailure, WalletError } from "@obsidion/core/errors"
import { createNode } from "@obsidion/sdk"
import type { QueryFactory } from "../runtime/query"

/** The config a page's node reads take. */
export interface NodeGenerationsConfig {
  nodeUrl: string
  nodeApiKey?: string
  sourceRollupApiKey?: string
  sourceRollups?: readonly { nodeUrl: string }[]
}

/** The Aztec major version of each node the page reads. */
export interface NodeGenerations {
  /** The Aztec major version `nodeUrl` runs. */
  major(nodeUrl: string): Promise<string>
  /** Whether `nodeUrl` runs another Aztec major version than the active node. */
  isOther(nodeUrl: string): Promise<boolean>
  /**
   * The Aztec major version of the source rollup at `rollupAddress` when it differs from the active
   * node's. Undefined for the active generation, or a rollup no profile version names. Rejects when
   * a source node does not answer and no other names the rollup, so a caller can read it again.
   */
  retiredMajor(rollupAddress: string): Promise<string | undefined>
}

type NodeInfo = {
  nodeVersion: string
  l1ContractAddresses: { rollupAddress: { toString(): string } }
}

/** The Aztec major version a node's version string names, whatever its patch or prefix. */
export const aztecMajorOf = (version: string) => version.replace(/^v/, "").split(".")[0]!

/**
 * The node reads over `config`, each node's kept for the page and read again after a failure.
 * `node` opens a client, the SDK's by default.
 */
export function nodeGenerations(
  config: NodeGenerationsConfig,
  query: QueryFactory,
  node: (url: string, apiKey?: string) => { getNodeInfo(): Promise<NodeInfo> } = createNode,
): NodeGenerations {
  /** The Aztec major version and L1 rollup a node runs. `getNodeInfo` reads the same on every version. */
  const identities = query<[string], { major: string; rollupAddress: string }>("nodeIdentity", {
    load: async (nodeUrl) => {
      const apiKey = nodeUrl === config.nodeUrl ? config.nodeApiKey : config.sourceRollupApiKey
      const info = await node(nodeUrl, apiKey).getNodeInfo()
      return {
        major: aztecMajorOf(info.nodeVersion),
        rollupAddress: info.l1ContractAddresses.rollupAddress.toString().toLowerCase(),
      }
    },
  })
  const identityOf = (nodeUrl: string) => identities(nodeUrl).read()

  const major = (nodeUrl: string) => identityOf(nodeUrl).then((identity) => identity.major)

  return {
    major,
    async isOther(nodeUrl) {
      const [source, active] = await Promise.all([major(nodeUrl), major(config.nodeUrl)])
      return source !== active
    },
    async retiredMajor(rollupAddress) {
      const address = rollupAddress.toLowerCase()
      let unanswered: unknown
      for (const { nodeUrl } of config.sourceRollups ?? []) {
        const identity = await identityOf(nodeUrl).catch(
          (error: unknown) => void (unanswered ??= error),
        )
        if (identity?.rollupAddress !== address) continue
        // eslint-disable-next-line local/no-swallow -- ZKM-1671
        const active = await identityOf(config.nodeUrl).catch(() => undefined)
        return identity.major !== active?.major ? identity.major : undefined
      }
      if (unanswered !== undefined) {
        const { code, detail } = toFailure(unanswered)
        throw new WalletError(code, detail, { cause: unanswered })
      }
      return undefined
    },
  }
}
