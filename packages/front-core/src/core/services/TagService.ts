import { normalizeTag } from "../../utils/normalizeTag"

export interface TagLookupResult {
  exists: boolean
  status: "active" | "retired" | "not_found"
  successor?: string
}

export interface TagResolveResult {
  l2Address: string
  rollupId: string
  taggingPublicKey: string
  xmtpAddress?: string | null
  xmtpInboxId?: string | null
}

export interface TagRetiredResult {
  retired: true
  successor: string
}

export class TagService {
  constructor(private readonly baseUrl: string) {}

  async registerTag(
    tag: string,
    l2Address: string,
    taggingPublicKey: string,
    rollupId: string,
    signature: string,
    xmtpAddress: string,
    xmtpInboxId?: string,
    attestAssertion?: string,
    keyId?: string,
    stealthKeys?: {
      spendingPublicKey: string
      viewingKeyNodeXpriv: string
      refundBasePublicKey: string
      stealthSignature: string
    },
  ): Promise<{ tag: string }> {
    const normalized = normalizeTag(tag)
    const res = await fetch(`${this.baseUrl}/register-tag`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tag: normalized,
        l2Address,
        taggingPublicKey,
        rollupId,
        signature,
        xmtpAddress,
        ...(xmtpInboxId ? { xmtpInboxId } : {}),
        ...(attestAssertion ? { attestAssertion } : {}),
        ...(keyId ? { keyId } : {}),
        ...(stealthKeys ? stealthKeys : {}),
      }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error || `Registration failed: ${res.status}`)
    }
    return res.json()
  }

  async lookupTag(tag: string): Promise<TagLookupResult> {
    const normalized = normalizeTag(tag)
    const res = await fetch(`${this.baseUrl}/lookup/${encodeURIComponent(normalized)}`)
    if (!res.ok) {
      throw new Error(`Lookup failed: ${res.status}`)
    }
    return res.json()
  }

  async resolveL2(tag: string, rollupId: string): Promise<TagResolveResult | TagRetiredResult> {
    const normalized = normalizeTag(tag)
    const res = await fetch(
      `${this.baseUrl}/resolve-l2/${encodeURIComponent(normalized)}?rollup=${encodeURIComponent(
        rollupId,
      )}`,
    )
    if (res.status === 410) {
      const body = await res.json()
      return { retired: true as const, successor: body.successor }
    }
    if (!res.ok) {
      throw new Error(`Resolution failed: ${res.status}`)
    }
    return res.json()
  }

  async updateTag(
    oldTag: string,
    newTag: string,
    l2Address: string,
    signature: string,
    attestAssertion?: string,
    keyId?: string,
  ): Promise<{ oldTag: string; newTag: string }> {
    const res = await fetch(`${this.baseUrl}/update-tag`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        oldTag: normalizeTag(oldTag),
        newTag: normalizeTag(newTag),
        l2Address,
        signature,
        ...(attestAssertion ? { attestAssertion } : {}),
        ...(keyId ? { keyId } : {}),
      }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error || `Update failed: ${res.status}`)
    }
    return res.json()
  }
}
