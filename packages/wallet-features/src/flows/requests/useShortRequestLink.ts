import { useCallback, useMemo, useState } from "react"
import { memoryStore } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { ShareableRequest } from "./shortRequest"
import {
  shortRequestLink,
  type ShortRequestSession,
  type ShortRequestView,
} from "./shortRequestLink"

/** The short link to share for a request, and the hand-out that publishes it (`shortRequestLink`). */
export function useShortRequestLink(
  session: ShortRequestSession,
  code: ShareableRequest | undefined,
) {
  const link = useMemo(() => code && shortRequestLink(session, code), [session, code])
  const [noCode] = useState(() => memoryStore<ShortRequestView | undefined>(undefined).readonly)
  const view = useStore<ShortRequestView | undefined>(link?.view ?? noCode)
  const publish = useCallback(() => link?.publish(), [link])
  return { url: view?.url, qrUrl: view?.qrUrl, status: view?.status ?? "idle", publish }
}
