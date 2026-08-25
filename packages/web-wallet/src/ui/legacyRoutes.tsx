import { Navigate, useLocation } from "react-router-dom"

/**
 * In-app `/links…` URLs forward to their Groups & Links address, fragment intact — the fragment IS
 * the link, so dropping it would lose the pot. A bookmark or a tab left open still lands.
 *
 * The shared `/link#…` and `/join#…` URLs are not in here: they are public addresses that live in
 * other people's chats.
 */
export const LEGACY_POT_PATHS: Record<string, string> = {
  "links": "/pots",
  "links/new": "/pots/new-link",
  "links/new-split": "/pots/new-pot",
  "links/new-group": "/pots/new-group",
  "links/pot": "/pots/pot",
  "links/group": "/pots/group",
}

export function LegacyRedirect({ to }: { to: string }) {
  const { search, hash } = useLocation()
  return <Navigate to={`${to}${search}${hash}`} replace />
}
