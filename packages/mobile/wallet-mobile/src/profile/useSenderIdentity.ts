import { useUserProfile } from "./useUserProfile"

/**
 * Resolves the current user's display identity for surfaces that need a
 * "From: name @handle" presentation (e.g. the redesigned paylink-create
 * `From` card).
 *
 * The profile model currently exposes only `tag` (no separate display name).
 * While that's the case, `name` is `tag` capitalized and `handle` is the
 * `@`-prefixed `tag`. When the profile gains a real `displayName` field,
 * change this selector — call sites do not.
 *
 * Falls back to `{ name: "You", handle: "" }` when the profile is loading
 * or has no `tag` yet, so consumers never render an empty card.
 */
export function useSenderIdentity(): { name: string; handle: string } {
  const { profile } = useUserProfile()
  const tag = profile?.identity.tag

  if (!tag || tag.length === 0) {
    return { name: "You", handle: "" }
  }

  const name = tag.charAt(0).toUpperCase() + tag.slice(1)
  return { name, handle: `@${tag}` }
}
