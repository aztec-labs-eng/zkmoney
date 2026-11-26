import type { Address } from "viem"
import { acrossFills, type BridgeFillDetector } from "@obsidion/front-core/headless"

/** What the detectors read of the profile: its Across bridge's spoke pool. */
export interface FillDetectorConfig {
  features: { across?: { spokePool?: string } }
}

/** The profile's bridges whose fills a funding receipt is read for. */
export function bridgeFillDetectors(config: FillDetectorConfig): BridgeFillDetector[] {
  const spokePool = config.features.across?.spokePool
  return spokePool ? [acrossFills([spokePool as Address])] : []
}

/** Whether the profile names a bridge whose fills a funding receipt is read for. */
export const readsBridgeFills = (config: FillDetectorConfig) =>
  bridgeFillDetectors(config).length > 0
