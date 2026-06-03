/**
 * Restore inspection (dev/test only) — renders a human-readable snapshot of the
 * XMTP data that a restore() just imported, so we can eyeball the shape of the
 * conversational layer and decide how to handle it in future work.
 *
 * This file is PURE: it owns the data shapes + Markdown rendering and imports no
 * native modules, so it is unit-testable. The on-device collection (enumerating
 * live conversations + messages) and the console logging live in the wiring
 * layer (`xmtpArchiveServiceWiring.ts`), which is validated on-device, not in CI.
 *
 * NOT a production feature: it is gated behind `restoreInspectionEnabled()` and
 * logs the rendered report to the Metro/Xcode console. Remove or fold into a
 * real debug surface once we've used it to scope the follow-ups.
 */

/** The transfer content type — the one payload kind we currently decode. */
export const AZTEC_SEND_TRANSFER_TYPE_ID = "obsidion.xyz/aztec-send-transfer:1.1"

export interface MessageSnapshot {
  id: string
  sentNs: number
  senderInboxId: string
  contentTypeId: string
  deliveryStatus: string
  isTransfer: boolean
  /** Decoded text / JSON / fallback, sanitized + bounded for a Markdown cell. */
  preview: string
  /** Set when `content()` threw (no codec for this type, or decode failed). */
  decodeError?: string
}

export interface ConversationSnapshot {
  id: string
  topic: string
  kind: "dm" | "group" | "unknown"
  active: boolean
  consent: string
  /** DM peer inbox id (null/omitted for groups or when unavailable). */
  peerInboxId?: string | null
  messages: MessageSnapshot[]
}

export interface ArchiveSnapshot {
  capturedAtMs: number
  env: string
  inboxId: string | null
  conversations: ConversationSnapshot[]
}

/** Dev/test gate. Always off in a normal production build. */
export function restoreInspectionEnabled(): boolean {
  return (
    typeof __DEV__ !== "undefined" && __DEV__ === true
  ) || process.env.EXPO_PUBLIC_INSPECT_RESTORE === "true"
}

const MAX_PREVIEW = 200

/** Make an arbitrary value safe to drop into a single Markdown table cell. */
export function sanitizeCell(value: string): string {
  const collapsed = value.replace(/\r?\n/g, " ⏎ ").replace(/\|/g, "\\|").trim()
  return collapsed.length > MAX_PREVIEW ? `${collapsed.slice(0, MAX_PREVIEW)}…` : collapsed
}

/** First 8 chars + ellipsis — keeps long ids readable in tables. */
function short(id: string | null | undefined): string {
  if (!id) return "—"
  return id.length > 10 ? `${id.slice(0, 8)}…` : id
}

function nsToIso(sentNs: number): string {
  // sentNs is nanoseconds since epoch; JS Date works in ms.
  return new Date(Math.floor(sentNs / 1_000_000)).toISOString()
}

function renderConversation(conv: ConversationSnapshot): string {
  const lines: string[] = []
  const peer = conv.peerInboxId ? ` · peer ${short(conv.peerInboxId)}` : ""
  lines.push(`## ${conv.kind} ${short(conv.id)} — ${conv.consent}${peer}`)
  lines.push("")
  lines.push(
    `- id: \`${conv.id}\``,
    `- topic: \`${conv.topic}\``,
    `- active: ${conv.active}`,
    `- messages: ${conv.messages.length}`,
    "",
  )
  if (conv.messages.length === 0) {
    lines.push("_No messages._", "")
    return lines.join("\n")
  }
  lines.push("| # | sentAt (UTC) | sender | type | delivery | content |")
  lines.push("|---|---|---|---|---|---|")
  conv.messages.forEach((m, i) => {
    const type = m.isTransfer ? "**transfer**" : sanitizeCell(m.contentTypeId)
    const content = m.decodeError
      ? `⚠️ ${sanitizeCell(m.decodeError)}`
      : sanitizeCell(m.preview)
    lines.push(
      `| ${i + 1} | ${nsToIso(m.sentNs)} | ${short(m.senderInboxId)} | ${type} | ${m.deliveryStatus} | ${content} |`,
    )
  })
  lines.push("")
  return lines.join("\n")
}

/** Render the full snapshot as a Markdown report. */
export function renderSnapshotMarkdown(s: ArchiveSnapshot): string {
  const totalMessages = s.conversations.reduce((n, c) => n + c.messages.length, 0)
  const transferCount = s.conversations.reduce(
    (n, c) => n + c.messages.filter((m) => m.isTransfer).length,
    0,
  )
  const typeCounts = new Map<string, number>()
  for (const c of s.conversations) {
    for (const m of c.messages) {
      typeCounts.set(m.contentTypeId, (typeCounts.get(m.contentTypeId) ?? 0) + 1)
    }
  }

  const head: string[] = [
    "# XMTP restore snapshot",
    "",
    `- captured: ${new Date(s.capturedAtMs).toISOString()}`,
    `- env: \`${s.env}\``,
    `- inboxId: \`${s.inboxId ?? "—"}\``,
    `- conversations: ${s.conversations.length}`,
    `- messages: ${totalMessages} (${transferCount} transfer)`,
    "",
    "### content types",
    "",
    ...(typeCounts.size === 0
      ? ["_None._"]
      : [...typeCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([id, n]) => `- \`${id}\`: ${n}`)),
    "",
  ]

  const body =
    s.conversations.length === 0
      ? ["_No conversations were restored._"]
      : s.conversations.map(renderConversation)

  return [...head, ...body].join("\n")
}
