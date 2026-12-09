import type { QueryEntry } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { Invite } from "./loadInvite"

const NONE: Invite = { credited: false }

export function useInvite(session: { invite: QueryEntry<Invite> }): Invite {
  return useStore(session.invite, (state) => (state.status === "ready" ? state.value : NONE))
}
