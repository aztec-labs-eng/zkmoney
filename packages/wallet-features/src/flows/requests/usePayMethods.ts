import { useState } from "react"
import {
  memoryStore,
  type FoundPayDetails,
  type PayDetailsRef,
  type PayMethod,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { linkPayMethods } from "./payMethods"

/** The requester's ways a link names (`ref`), read by its seed; none until the record is read. */
export function usePayMethods(
  page: { payDetailsOf: (seed: string) => ReadonlyStore<QueryState<FoundPayDetails | null>> },
  ref: PayDetailsRef | undefined,
): readonly PayMethod[] {
  const [unread] = useState(
    () =>
      memoryStore<QueryState<FoundPayDetails | null>>({ status: "pending", refreshing: false })
        .readonly,
  )
  const details = useStore(ref ? page.payDetailsOf(ref.seed) : unread)
  return linkPayMethods(ref, details.status === "ready" ? details.value : null)
}
