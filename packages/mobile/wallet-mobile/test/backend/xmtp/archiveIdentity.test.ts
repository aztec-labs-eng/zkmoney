import { describe, it, expect } from "vitest"

import {
  archiveObjectName,
  decideOverwrite,
  openBundle,
  openSidecar,
  sealBundle,
  sealSidecar,
  sha256OfBase64,
  type SidecarPayload,
} from "../../../src/backend/xmtp/archiveIdentity"

const KEY = new Uint8Array(32).fill(7)
const KEY2 = new Uint8Array(32).fill(9)

describe("archiveObjectName", () => {
  it("is deterministic for the same key/inbox/env", () => {
    expect(archiveObjectName(KEY, "inbox1", "dev")).toBe(archiveObjectName(KEY, "inbox1", "dev"))
  })

  it("differs by inbox, env, and key", () => {
    const base = archiveObjectName(KEY, "inbox1", "dev")
    expect(archiveObjectName(KEY, "inbox2", "dev")).not.toBe(base)
    expect(archiveObjectName(KEY, "inbox1", "production")).not.toBe(base)
    expect(archiveObjectName(KEY2, "inbox1", "dev")).not.toBe(base)
  })

  it("is opaque (no inbox-id substring) and fixed length", () => {
    const name = archiveObjectName(KEY, "inbox-secret", "dev")
    expect(name).not.toContain("inbox-secret")
    expect(name).toHaveLength(32)
  })
})

describe("sidecar seal / open", () => {
  const payload: SidecarPayload = {
    v: 1,
    exportedAtNs: 100,
    complete: true,
    installationId: "inst-1",
    archiveSha256: "abc",
  }

  it("round-trips under the same key", () => {
    expect(openSidecar(KEY, sealSidecar(KEY, payload))).toEqual(payload)
  })

  it("returns null under a different key", () => {
    expect(openSidecar(KEY2, sealSidecar(KEY, payload))).toBeNull()
  })

  it("returns null on tampered ciphertext", () => {
    const buf = Buffer.from(sealSidecar(KEY, payload), "base64")
    buf[buf.length - 1] = buf[buf.length - 1]! ^ 0xff
    expect(openSidecar(KEY, buf.toString("base64"))).toBeNull()
  })

  it("returns null on malformed / too-short input", () => {
    expect(openSidecar(KEY, "AAAA")).toBeNull()
  })
})

describe("bundle seal / open", () => {
  const bundle = {
    v: 1,
    account: { completeAddress: "0xabc", name: "alice" },
    contacts: [
      { address: "0x1", name: "bob" },
      { address: "0x2", name: "carol" },
    ],
    transactions: [{ txHash: "0xdead", action: "send", amount: 1000 }],
    nested: { deep: { count: 3, ok: true } },
  }

  it("round-trips an arbitrary nested JSON value under the same key", () => {
    expect(openBundle(KEY, sealBundle(KEY, bundle))).toEqual(bundle)
  })

  it("produces a different ciphertext on each seal (random IV)", () => {
    expect(sealBundle(KEY, bundle)).not.toBe(sealBundle(KEY, bundle))
  })

  it("returns null under a different key", () => {
    expect(openBundle(KEY2, sealBundle(KEY, bundle))).toBeNull()
  })

  it("returns null on tampered ciphertext", () => {
    const buf = Buffer.from(sealBundle(KEY, bundle), "base64")
    buf[buf.length - 1] = buf[buf.length - 1]! ^ 0xff
    expect(openBundle(KEY, buf.toString("base64"))).toBeNull()
  })

  it("returns null on malformed / too-short input", () => {
    expect(openBundle(KEY, "AAAA")).toBeNull()
  })
})

describe("sha256OfBase64", () => {
  it("is deterministic and 64 hex chars", () => {
    const b64 = Buffer.from("hello").toString("base64")
    expect(sha256OfBase64(b64)).toBe(sha256OfBase64(b64))
    expect(sha256OfBase64(b64)).toHaveLength(64)
  })

  it("changes with content", () => {
    const a = sha256OfBase64(Buffer.from("a").toString("base64"))
    const b = sha256OfBase64(Buffer.from("b").toString("base64"))
    expect(a).not.toBe(b)
  })
})

describe("decideOverwrite", () => {
  const s = (exportedAtNs: number, complete: boolean): SidecarPayload => ({
    v: 1,
    exportedAtNs,
    complete,
    installationId: null,
    archiveSha256: "x",
  })

  it("proceeds when there is no existing archive", () => {
    expect(decideOverwrite(null, { exportedAtNs: 1, complete: false })).toBe("proceed")
  })

  it("lets completeness win over recency", () => {
    expect(decideOverwrite(s(100, false), { exportedAtNs: 1, complete: true })).toBe("proceed")
    expect(decideOverwrite(s(1, true), { exportedAtNs: 100, complete: false })).toBe(
      "refused-less-complete",
    )
  })

  it("among equal completeness, requires strictly newer", () => {
    expect(decideOverwrite(s(100, true), { exportedAtNs: 101, complete: true })).toBe("proceed")
    expect(decideOverwrite(s(100, true), { exportedAtNs: 100, complete: true })).toBe("refused-older")
    expect(decideOverwrite(s(100, true), { exportedAtNs: 99, complete: true })).toBe("refused-older")
  })
})
