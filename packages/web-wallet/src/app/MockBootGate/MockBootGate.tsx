/**
 * A demo boot that follows `/dev/mock/` moves: a move onto another mock builds that mock's page in
 * this document, and the app remounts over it.
 */
import { useState } from "react"
import { useStore, type QueryEntry } from "@obsidion/front-core"
import { BootGate } from "../../BootGate"
import type { PageBoot } from "../sessionDeps"
import { MockFollow } from "../devRoutes"
import { mockBoots } from "../mockBoots"

export function MockBootGate({
  first,
  next,
}: {
  first: QueryEntry<PageBoot>
  next: () => QueryEntry<PageBoot>
}) {
  const [boots] = useState(() => mockBoots(first, next))
  const { generation, boot } = useStore(boots.current)
  return (
    <MockFollow.Provider value={boots.follow}>
      <BootGate key={generation} boot={boot} />
    </MockFollow.Provider>
  )
}
