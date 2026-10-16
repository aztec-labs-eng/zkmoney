import { useIncomingRequests } from "./useIncomingRequests"

/** Pending requests from people outside the contact book, gated by the Settings preference. */
export function useNonContactRequests() {
  const { otherRequests, allowed, setAllowed, unavailable } = useIncomingRequests()
  return { requests: otherRequests, allowed, setAllowed, unavailable: allowed && unavailable }
}
