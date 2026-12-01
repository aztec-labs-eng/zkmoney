import type { Store } from "@obsidion/front-core"
import { openEndpointsHold } from "../../../session/endpointsHold"
import { useScreenFlow } from "../../parts/useScreenFlow"

/** Holds the endpoints pill disabled while it is mounted: a screen renders it while its work runs. */
export function EndpointsHold({ holds }: { holds: Store<number> }): null {
  useScreenFlow({ holds }, openEndpointsHold)
  return null
}
