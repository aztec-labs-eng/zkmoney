import { useEffect, useState } from "react"
import { fetchLiveProfilePortal, getConfig } from "../../config/env"

export const PROFILE_REPOINT_POLL_MS = 5 * 60_000

export function useProfileRepoint(pollMs = PROFILE_REPOINT_POLL_MS): boolean {
  const [repointed, setRepointed] = useState(false)
  useEffect(() => {
    const booted = getConfig().oxideProfile.portal.toLowerCase()
    let cancelled = false
    const tick = async () => {
      try {
        const live = (await fetchLiveProfilePortal()).toLowerCase()
        if (!cancelled && live !== booted) setRepointed(true)
      } catch (error) {
        console.warn("[migration] profile poll failed:", error)
      }
    }
    const timer = setInterval(() => void tick(), pollMs)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [pollMs])
  return repointed
}
