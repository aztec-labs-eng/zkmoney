/**
 * EnsGatewayXmtpClient — INERT since the ens-gateway cutover. The gateway's
 * `/resolve-xmtp/:address` reverse-resolution surface was retired with the
 * service, and the tag↔XMTP mapping it served does not exist on-chain (the
 * oxide Registry stores only the one-way nameHash). Reverse resolution now
 * always resolves `null`, so peer labels degrade to truncated addresses.
 *
 * The class (and its call sites) is deliberately kept rather than deleted:
 * the future Aztec-address→inbox mapping workstream re-wires this seam onto
 * its replacement, and removing the plumbing now would only churn the frozen
 * XMTP surface twice.
 */

export interface XmtpPeerRecord {
  tag: string
  l2Address: string
  xmtpAddress: string
}

export class EnsGatewayXmtpClient {
  /**
   * Reverse-resolve an XMTP Ethereum-format address to its owning tag.
   * Backendless — always resolves `null` (peer unknown); callers already
   * treat `null` as the degrade-to-address-label case.
   */
  async resolveByXmtpAddress(
    _xmtpAddress: string,
    _rollupId: string,
  ): Promise<XmtpPeerRecord | null> {
    return null
  }
}
