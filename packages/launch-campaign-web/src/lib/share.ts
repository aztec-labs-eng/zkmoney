import { INVITE } from "../copy"

export type ShareTargetId = "x" | "telegram" | "whatsapp" | "signal" | "discord" | "reddit"

export interface ShareTarget {
  id: ShareTargetId
  label: string
  /**
   * Builds the compose URL, or returns null for platforms with no web compose intent. Those
   * copy the message instead — per-platform behavior beyond WhatsApp is out of scope (ULT-566).
   */
  composeUrl: ((message: string, link: string) => string) | null
}

export const SHARE_TARGETS: readonly ShareTarget[] = [
  {
    id: "x",
    label: "X.com",
    composeUrl: (message, link) => xComposeUrl(message, link),
  },
  {
    id: "telegram",
    label: "Telegram",
    composeUrl: (message, link) =>
      `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(message)}`,
  },
  {
    id: "whatsapp",
    label: "WhatsApp",
    // No separate url param, so the body carries the link line too.
    composeUrl: (_message, link) =>
      `https://wa.me/?text=${encodeURIComponent(inviteMessage(link))}`,
  },
  { id: "signal", label: "Signal", composeUrl: null },
  { id: "discord", label: "Discord", composeUrl: null },
  {
    id: "reddit",
    label: "Reddit",
    composeUrl: (message, link) =>
      `https://www.reddit.com/submit?url=${encodeURIComponent(link)}&title=${encodeURIComponent(
        message,
      )}`,
  },
]

/**
 * X's compose intent. The share card rides along as the link preview rather than an upload:
 * the web intent cannot attach media, so invite.zk.money has to serve the card as its OG image.
 */
export function xComposeUrl(text: string, link: string): string {
  const params = new URLSearchParams({ text, url: link })
  return `https://x.com/intent/post?${params.toString()}`
}

/** The invite body for targets that cannot take the link as a separate parameter. */
export function inviteMessage(link: string): string {
  return `${INVITE.message}\n\n${INVITE.messageLinkPrefix} ${link}`
}

/**
 * Opens a compose flow in a new tab. Deliberately fire-and-forget: the campaign never waits
 * for confirmation that a post was published.
 */
export function openCompose(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer")
}

/** Copies `text`, resolving false when the clipboard is unavailable (insecure origin, denied). */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
