import { useState } from "react"
import { memoryStore, type FoundPayDetails, type QueryState } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { PayDetailsReads } from "../payDetails/payDetails"
import { splitLink, type SplitLink } from "./splitLanding"
import type { SplitReads } from "./splits"

/**
 * The split the link's seed (0x-hex) names, with the requester's ways to be paid it shows, and the
 * read again a failed one asks for.
 */
export function useSplitLink(
  page: { splitOf: SplitReads; payDetailsOf: PayDetailsReads },
  seed: string,
): { link: SplitLink; retry: () => void } {
  const [unread] = useState(
    () =>
      memoryStore<QueryState<FoundPayDetails | null>>({ status: "pending", refreshing: false })
        .readonly,
  )
  const entry = page.splitOf(seed)
  const found = useStore(entry)
  const detailsSeed = found.status === "ready" ? found.value?.payDetails?.seed : undefined
  const details = useStore(detailsSeed ? page.payDetailsOf(detailsSeed) : unread)
  return { link: splitLink(found, details), retry: () => entry.refresh() }
}
