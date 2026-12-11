import { useStore } from "@obsidion/front-core/react"
import type { PayDetailsReads } from "../payDetails/payDetails"
import { usePayMethods } from "../requests/usePayMethods"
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
  const entry = page.splitOf(seed)
  const found = useStore(entry)
  const methods = usePayMethods(
    page,
    found.status === "ready" ? found.value?.payDetails : undefined,
  )
  return { link: splitLink(found, methods), retry: () => entry.refresh() }
}
