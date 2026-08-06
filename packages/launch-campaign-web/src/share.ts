// Share/compose helpers. The share card image itself is attached at integration
// time via the invite link's OG card; the web intents below only carry text.
import { referralLink, SHARE_POST_DRAFT, type WaitlistUser } from "./mocks"

/** Message used for invite shares (WhatsApp reference copy from ULT-566). */
export function inviteMessage(user: WaitlistUser): string {
  return (
    "No one should see what I spend my money on. Now, no one can. " +
    "Public tags... private everything else.\n\n" +
    `Join the waitlist for private payments: https://${referralLink(user)}`
  )
}

/** Opens X's native compose flow pre-filled with the share-tag draft + invite link. */
export function openXCompose(user: WaitlistUser): void {
  const text = `${SHARE_POST_DRAFT}\n\nhttps://${referralLink(user)}`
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
  user: WaitlistUser,
): Promise<"opened" | "copied" | "copy-failed"> {
  const text = inviteMessage(user)
  const url = `https://${referralLink(user)}`
  const open = (href: string) => window.open(href, "_blank", "noopener")
  switch (platform) {
    case "x":
      open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`)
      return "opened"
    case "telegram":
      open(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`)
      return "opened"
    case "whatsapp":
      open(`https://wa.me/?text=${encodeURIComponent(text)}`)
      return "opened"
    case "reddit":
      open(
        `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encodeURIComponent(text)}`,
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
