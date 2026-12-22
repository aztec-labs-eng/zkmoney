import { bestEffort, toFailure, WalletError } from "@obsidion/core/errors"
import { createNode } from "@obsidion/sdk"
import type { QueryFactory } from "../runtime/query"

export interface NodeGenerationsConfig {
  nodeUrl: string
  nodeApiKey?: string
  sourceRollupApiKey?: string
  sourceRollups?: readonly { nodeUrl: string }[]
}

export interface NodeGenerations {
  major(nodeUrl: string): Promise<string>
  isOther(nodeUrl: string): Promise<boolean>
  retiredMajor(rollupAddress: string): Promise<string | undefined>
}

type NodeInfo = {
  nodeVersion: string
  l1ContractAddresses: { rollupAddress: { toString(): string } }
}

export const aztecMajorOf = (version: string) => version.replace(/^v/, "").split(".")[0]!

export function nodeGenerations(
  config: NodeGenerationsConfig,
  query: QueryFactory,
  node: (url: string, apiKey?: string) => { getNodeInfo(): Promise<NodeInfo> } = createNode,
): NodeGenerations {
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
        const active = await bestEffort("unknown", identityOf(config.nodeUrl))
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
