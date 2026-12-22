import type { Address } from "viem"
import { acrossFills, type BridgeFillDetector } from "@obsidion/front-core/headless"

export interface FillDetectorConfig {
  features: { across?: { spokePool?: string } }
}

export function bridgeFillDetectors(config: FillDetectorConfig): BridgeFillDetector[] {
  const spokePool = config.features.across?.spokePool
  return spokePool ? [acrossFills([spokePool as Address])] : []
}

export const readsBridgeFills = (config: FillDetectorConfig) =>
  bridgeFillDetectors(config).length > 0
