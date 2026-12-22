import type { FoundSplit, QueryState } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useOptionalStore } from "../useOptionalStore"
import type { PayDetailsReads } from "../payDetails/payDetails"
import { usePayMethods } from "../requests/usePayMethods"
import { splitLink, type SplitLink } from "./splitLanding"
import type { SplitReads } from "./splits"

const UNASKED: QueryState<FoundSplit | null> = { status: "pending", refreshing: false }

export function useSplitLink(
  page: { splitOf: SplitReads; splitArrivalOf: SplitReads; payDetailsOf: PayDetailsReads },
  seed: string,
): { link: SplitLink; retry: () => void } {
  const entry = page.splitOf(seed)
  const read = useStore(entry)
  const unpublished = read.status === "ready" && read.value === null
  const arrival = useOptionalStore(unpublished ? page.splitArrivalOf(seed) : undefined, UNASKED)
  const found = unpublished && arrival.status === "ready" && arrival.value ? arrival : read
  const methods = usePayMethods(
    page,
    found.status === "ready" ? found.value?.payDetails : undefined,
  )
  return { link: splitLink(found, methods), retry: () => entry.refresh() }
}
