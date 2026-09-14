/** Generated transport examples. No message or PDF comes from the invoice corpus. */
export const mimeBytes = (text: string) => new TextEncoder().encode(text)
export const MIME_FIXTURE_PDF = mimeBytes("%PDF-1.4\nsynthetic MIME test\n%%EOF")

export function mimePart(headers: readonly string[], content: string): string {
  return `${headers.join("\r\n")}\r\n\r\n${content}`
}

export function mimeMultipart(
  boundary: string,
  parts: readonly string[],
  options: { preamble?: string; epilogue?: string } = {},
): string {
  const preamble = options.preamble ? `${options.preamble}\r\n` : ""
  return `${preamble}--${boundary}\r\n${parts.join(`\r\n--${boundary}\r\n`)}\r\n--${boundary}--\r\n${options.epilogue ?? ""}`
}

export function mimePdfPart(
  options: { bytes?: Uint8Array; wrap?: number; headers?: readonly string[] } = {},
): string {
  const encoded = Buffer.from(options.bytes ?? MIME_FIXTURE_PDF).toString("base64")
  const width = options.wrap ?? 76
  const wrapped = width ? encoded.match(new RegExp(`.{1,${width}}`, "g"))!.join("\r\n") : encoded
  return mimePart(
    options.headers ?? ["Content-Type: application/pdf", "Content-Transfer-Encoding: base64"],
    wrapped,
  )
}

export function nestedMimeFixture() {
  const boundary = "outer_test_boundary"
  const alternative = mimePart(
    ['Content-Type: multipart/alternative; boundary="alternative_test_boundary"'],
    mimeMultipart("alternative_test_boundary", [
      mimePart(["Content-Type: text/plain; charset=utf-8"], "Please see the attached invoice."),
      mimePart(
        ["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: quoted-printable"],
        "<p>Please see the attached invoice.</p>",
      ),
    ]).replace(/\r\n$/, ""),
  )
  const bodyText = mimeMultipart(boundary, [alternative, mimePdfPart()], {
    preamble: "This is a synthetic MIME message.",
    epilogue: "Synthetic epilogue.\r\n",
  })
  return {
    headers: `Content-Type: multipart/mixed; boundary="${boundary}"`,
    boundary,
    bodyText,
    body: mimeBytes(bodyText),
    pdf: MIME_FIXTURE_PDF,
  }
}
