/**
 * Tag resolution against a DEPLOYED legacy ens-gateway instance.
 *
 * The registration path (Schnorr-signed POST /register-tag) is RETIRED with
 * the ens-gateway decommission: wallet registration is App-Attest-gated on
 * the account-service a1 flow, which a bot cannot satisfy. Bot-tag
 * registration is deferred to the future XMTP-mapping workstream. Resolution
 * is kept only for pre-cutover identities served by a still-deployed gateway;
 * it degrades to "not found" when no gateway URL is configured.
 */
export interface ResolveTagOptions {
  tag: string
  rollupId: string
  gatewayUrl: string
}

export interface ResolveTagResult {
  l2Address: string
  taggingPublicKey: string
  rollupId: string
  /** Populated after the XMTP consolidation migration — null for legacy rows. */
  xmtpAddress: string | null
}

/**
 * Resolve a tag via ens-gateway `/resolve-l2/:tag?rollup=...`. Returns null
 * for 404 (unknown tag); throws on other non-2xx responses.
 */
export async function resolveTag(opts: ResolveTagOptions): Promise<ResolveTagResult | null> {
  if (!opts.gatewayUrl) return null
  const url =
    `${opts.gatewayUrl.replace(/\/$/, "")}/resolve-l2/${encodeURIComponent(opts.tag)}` +
    `?rollup=${encodeURIComponent(opts.rollupId)}`
  const res = await fetch(url)
  if (res.status === 404) return null
  if (!res.ok) {
    const errBody = await res.text().catch(() => res.statusText)
    throw new Error(`ens-gateway /resolve-l2 failed (${res.status}): ${errBody}`)
  }
  const json = (await res.json()) as {
    l2Address: string
    taggingPublicKey: string
    rollupId: string
    xmtpAddress?: string | null
  }
  return {
    l2Address: json.l2Address,
    taggingPublicKey: json.taggingPublicKey,
    rollupId: json.rollupId,
    xmtpAddress: json.xmtpAddress ?? null,
  }
}
