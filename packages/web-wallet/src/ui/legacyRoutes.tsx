import { Navigate, useLocation } from "react-router-dom"

/**
 * In-app `/links…` URLs forward to their Groups and pots address, fragment intact — the fragment IS
 * the link, so dropping it would lose the pot. A bookmark or a tab left open still lands.
 *
 * A group is not a link: its fragment is a local id, so the old group addresses forward to the
 * list rather than to a screen their fragment cannot open.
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
  "links/group": "/pots",
  "pots/group": "/pots",
}

export function LegacyRedirect({ to }: { to: string }) {
  const { search, hash } = useLocation()
  return <Navigate to={`${to}${search}${hash}`} replace />
}
