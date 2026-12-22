import type { Store } from "@obsidion/front-core"
import { openEndpointsHold } from "../../../session/endpointsHold"
import { useScreenFlow } from "../../parts/useScreenFlow"

export function EndpointsHold({ holds }: { holds: Store<number> }): null {
  useScreenFlow({ holds }, openEndpointsHold)
  return null
}
