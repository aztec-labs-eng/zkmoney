import { mintableOrigin } from "@obsidion/front-core"
import type { Network } from "@obsidion/sdk"

/** Request links land on this deploy's pay page, unless a scanner would refuse its origin. */
export function requestLinkOrigin(network: Network): string {
  return mintableOrigin(location.origin, network)
}
