/**
 * Just enough MIME to reach the text parts and the headers. Not a general parser: a caller needs the
 * HTML body to read a total out of, and the header block to identify the sender.
 */

import { bytesToBinary, decodeBase64 } from "./bytes"

export interface Message {
  /** Header block with continuation lines folded onto one line each. */
  headers: string
  /** Body exactly as delivered, which is what the signed body hash covers. */
  body: string
}

export function split(raw: Uint8Array): Message | null {
  const s = bytesToBinary(raw)
  const at = s.match(/\r?\n\r?\n/)
  if (!at) return null
  return {
    headers: s.slice(0, at.index).replace(/\r?\n[ \t]+/g, " "),
    body: s.slice(at.index! + at[0].length),
  }
}

export function header(headers: string, name: string): string | null {
  const m = headers.match(new RegExp(`^${name}:\\s*(.*)$`, "im"))
  return m ? m[1]!.trim() : null
}

/** Only base64 is charset-decoded, because only base64 is certain to be whole octets here. */
const decode = (text: string, encoding: string): string => {
  const e = encoding.toLowerCase()
  if (e === "base64") {
    const bytes = decodeBase64(text.replace(/[^A-Za-z0-9+/=]/g, ""))
    return bytes === null ? "" : new TextDecoder().decode(bytes)
  }
  if (e === "quoted-printable")
    return text
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  return text
}

/** Every text/* leaf, decoded. Attachments are counted, never decoded. */
export function textParts(msg: Message): { parts: string[]; attachments: number } {
  const ct = header(msg.headers, "Content-Type") ?? "text/plain"
  const boundary = ct.match(/boundary="?([^";\s]+)"?/i)?.[1]
  if (!boundary) {
    const cte = header(msg.headers, "Content-Transfer-Encoding") ?? "7bit"
    return { parts: [decode(msg.body, cte)], attachments: 0 }
  }

  const parts: string[] = []
  let attachments = 0
  for (const chunk of msg.body.split(
    new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?\r?\n?`),
  )) {
    const sep = chunk.match(/\r?\n\r?\n/)
    if (!sep) continue
    const ph = chunk.slice(0, sep.index).replace(/\r?\n[ \t]+/g, " ")
    const type =
      ph
        .match(/Content-Type:\s*([^;\r\n]+)/i)?.[1]
        ?.trim()
        .toLowerCase() ?? ""
    if (!type.startsWith("text/")) {
      if (type) attachments++
      continue
    }
    const cte = ph.match(/Content-Transfer-Encoding:\s*(\S+)/i)?.[1] ?? "7bit"
    parts.push(decode(chunk.slice(sep.index! + sep[0].length), cte))
  }
  return { parts, attachments }
}

/** The address inside a `Name <addr@host>` header, or the header itself when it is bare. */
export function address(value: string | null): string | null {
  if (!value) return null
  return (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase() || null
}

export const domainOf = (addr: string | null): string | null => addr?.split("@")[1] ?? null
