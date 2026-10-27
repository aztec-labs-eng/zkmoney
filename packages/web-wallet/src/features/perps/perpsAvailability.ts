import { useOxideTuple } from "../withdraw/useOxideTuple"
import { PERPS_ENABLED, perpsDeployment } from "./perpsGateway"

/**
 * Whether the Hyperliquid route can be offered: the build turns it on, and the manifest names every contract a
 * funding reads and pays. `undefined` until the manifest answers.
 */
export function usePerpsAvailable(): boolean | undefined {
  const tuple = useOxideTuple(PERPS_ENABLED)
  if (!PERPS_ENABLED) return false
  if (tuple === undefined) return undefined
  return !!perpsDeployment(tuple)
}
