import type { Network } from "@obsidion/core/types"
import type { Fr } from "@aztec-labs/aztec.js/fields"

export type NetworkType = Network

export interface DeployOptions {
  network: NetworkType
  version: string
  nodeUrl?: string
  l1RpcUrl?: string
  l1ChainId?: number
  adminSecretKey?: Fr
  googleClientId?: string
  manifestSlicePath?: string
  sourceCommit?: string
}
