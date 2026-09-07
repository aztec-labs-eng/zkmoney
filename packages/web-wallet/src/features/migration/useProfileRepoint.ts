import { useQuery } from "@tanstack/react-query"
import { fetchLiveProfilePortal, getConfig } from "../../config/env"

export const PROFILE_REPOINT_POLL_MS = 5 * 60_000

export function useProfileRepoint(pollMs = PROFILE_REPOINT_POLL_MS): boolean {
  const booted = getConfig().oxideProfile.portal.toLowerCase()
  const { data } = useQuery({
    queryKey: ["profile-portal", booted],
    queryFn: () => fetchLiveProfilePortal(),
    initialData: booted,
    staleTime: pollMs,
    refetchInterval: pollMs,
    refetchOnWindowFocus: true,
    retry: false,
  })
  return data.toLowerCase() !== booted
}
