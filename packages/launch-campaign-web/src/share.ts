// Share/compose helpers. Each takes the full invite URL to share (from src/invites.ts); the
// invite link's OG card is what platforms render as the preview image.
import { SHARE_POST_DRAFT } from "./mocks"

/** Message used for invite shares (WhatsApp reference copy from ULT-566). */
export function inviteMessage(inviteUrl: string): string {
  return (
    "No one should see what I spend my money on. Now, no one can. " +
    "Public tags... private everything else.\n\n" +
    `Join the waitlist for private payments: ${inviteUrl}`
  )
}

/** Opens X's native compose flow pre-filled with the share-tag draft + invite link. */
export function openXCompose(inviteUrl: string): void {
  const text = `${SHARE_POST_DRAFT}\n\n${inviteUrl}`
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener")
}

export type SharePlatform = "x" | "telegram" | "whatsapp" | "signal" | "discord" | "reddit"

/**
 * Per-platform share behavior beyond WhatsApp is unspecified (ULT-566 out of scope); platforms
 * without a web share endpoint copy the message instead. Returns "copied" when that happened, or
 * "copy-failed" when clipboard access was denied or unavailable.
 */
export async function sharePlatform(
  platform: SharePlatform,
  inviteUrl: string,
): Promise<"opened" | "copied" | "copy-failed"> {
  const text = inviteMessage(inviteUrl)
  const open = (href: string) => window.open(href, "_blank", "noopener")
  switch (platform) {
    case "x":
      open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`)
      return "opened"
    case "telegram":
      open(
        `https://t.me/share/url?url=${encodeURIComponent(inviteUrl)}&text=${encodeURIComponent(text)}`,
      )
      return "opened"
    case "whatsapp":
      open(`https://wa.me/?text=${encodeURIComponent(text)}`)
      return "opened"
    case "reddit":
      open(
        `https://www.reddit.com/submit?url=${encodeURIComponent(inviteUrl)}&title=${encodeURIComponent(text)}`,
      )
      return "opened"
    case "signal":
    case "discord":
      try {
        await navigator.clipboard.writeText(text)
        return "copied"
      } catch {
        return "copy-failed"
      }
  }
}
