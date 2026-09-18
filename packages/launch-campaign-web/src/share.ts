// X compose helper. Takes the user's tag invite URL (src/invites.ts); the invite link's OG card
// is what X renders as the preview image.
import { SHARE_POST_DRAFT } from "./mocks"
import { displayInviteUrl } from "./invites"

/** The exact post text both share buttons prefill: the draft plus the bare tag link. */
export function sharePostText(inviteUrl: string): string {
  return `${SHARE_POST_DRAFT}\n\nReserve your tag here: ${displayInviteUrl(inviteUrl)}`
}

/** Opens X's native compose flow pre-filled with the shared post text. */
export function openXCompose(inviteUrl: string): void {
  const text = sharePostText(inviteUrl)
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener")
}
