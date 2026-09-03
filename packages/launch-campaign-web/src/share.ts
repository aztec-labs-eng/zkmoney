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

export type SharePlatform = "x" | "telegram" | "whatsapp" | "signal" | "discord"

/**
 * Hands the message to the OS share sheet, which lists the apps actually installed. The only route
 * to an app that publishes no share URL, and the reason tapping Signal or Discord on a phone can
 * reach them at all. Absent on desktop browsers; a dismissed sheet rejects with AbortError, which
 * is the user declining rather than a failure to report.
 */
async function shareViaSystem(text: string): Promise<boolean> {
  if (!navigator.share) return false
  try {
    await navigator.share({ text })
  } catch (err) {
    if ((err as { name?: string } | null)?.name !== "AbortError") return false
  }
  return true
}

/**
 * Opens the platform where it publishes a share URL, and those are universal links: a phone with
 * the app installed hands them to it, a browser without one falls back to the web flow. Signal and
 * Discord publish none, so they go through the system share sheet, and only copy the message where
 * that is unavailable too.
 *
 * Returns "copied" when the clipboard was the fallback taken, or "copy-failed" when even that was
 * denied.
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
    case "signal":
    case "discord":
      if (await shareViaSystem(text)) return "opened"
      try {
        await navigator.clipboard.writeText(text)
        return "copied"
      } catch {
        return "copy-failed"
      }
  }
}
