import { getConfig } from "../../config/env"
import { useOxideTuple } from "../withdraw/useOxideTuple"
import { perpsDeployment, perpsEnabledOn } from "./perpsGateway"

/**
 * Whether the Hyperliquid route can be offered: the build turns it on for the network, and the manifest names every
 * contract a funding reads and pays. `undefined` until the manifest answers.
 */
export function usePerpsAvailable(): boolean | undefined {
  const enabled = perpsEnabledOn(getConfig().network)
  const tuple = useOxideTuple(enabled)
  if (!enabled) return false
  if (tuple === undefined) return undefined
  return !!perpsDeployment(tuple)
}
