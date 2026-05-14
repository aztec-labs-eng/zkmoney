/**
 * EnsGatewayXmtpClient — thin typed fetch client for the ens-gateway XMTP
 * resolver surface (Unit 2 of the XMTP identity consolidation plan).
 *
 * Reverse-resolve (`/resolve-xmtp/:address`) answers "who owns this XMTP
 * address?", returning the canonical tag + L2 binding for a rollup or null
 * on 404.
 * Forward-resolve (`/resolve-l2/:tag`) is already covered by TagService in
 * @obsidion/front-core; this module wraps only the reverse path plus a
 * convenience forward helper so hooks depend on a single import.
 */

export interface XmtpPeerRecord {
  tag: string
  l2Address: string
  xmtpAddress: string
}

export class EnsGatewayXmtpClient {
  constructor(private readonly baseUrl: string) {}

  /**
   * Reverse-resolve an XMTP Ethereum-format address to its owning tag.
   * Returns `null` on 404 (unregistered, e.g. non-Obsidion peer). Throws on
   * other network / 5xx errors — callers that must degrade silently should
   * wrap in try/catch.
   */
  async resolveByXmtpAddress(
    xmtpAddress: string,
    rollupId: string,
  ): Promise<XmtpPeerRecord | null> {
    const url =
      `${this.trimmedBase()}/resolve-xmtp/${encodeURIComponent(xmtpAddress)}` +
      `?rollup=${encodeURIComponent(rollupId)}`
    const res = await fetch(url)
    if (res.status === 404) return null
    if (!res.ok) {
      const body = await res.text().catch(() => res.statusText)
      throw new Error(`ens-gateway /resolve-xmtp failed (${res.status}): ${body}`)
    }
    return (await res.json()) as XmtpPeerRecord
  }

  private trimmedBase(): string {
    return this.baseUrl.replace(/\/$/, "")
  }
}
