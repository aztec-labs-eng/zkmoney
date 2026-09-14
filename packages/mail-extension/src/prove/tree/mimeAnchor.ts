/** Bind the delivered PDF envelope to the same Content-Type bytes verified by DKIM. */
import { parseRootMimeHeaders } from "./mime"
import { HEADER_MAX_LEN } from "./dkim"

export function assertSignedPdfMime(signedHeader: string, rootHeaders: string): void {
  if (signedHeader.length > HEADER_MAX_LEN)
    throw new Error("The signed header is longer than the escrow verifies")
  if (signedHeader.includes("\r\n\r\n"))
    throw new Error("The signed MIME headers contain a premature blank line")
  const signed = parseRootMimeHeaders(signedHeader)
  const delivered = parseRootMimeHeaders(rootHeaders)
  if (
    signed.boundary_len !== delivered.boundary_len ||
    signed.boundary.some((byte, i) => byte !== delivered.boundary[i])
  ) {
    throw new Error("The PDF MIME boundary differs from the signed Content-Type")
  }
}
