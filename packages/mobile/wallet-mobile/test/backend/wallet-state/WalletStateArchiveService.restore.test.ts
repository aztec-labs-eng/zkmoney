import { describe, it, expect, vi } from "vitest"

import {
  WalletStateArchiveService,
  type RestorePreview,
  type WalletStateArchiveDeps,
} from "../../../src/backend/wallet-state/WalletStateArchiveService"
import {
  WalletStateBindingError,
  type MergeReport,
  type WalletStateBundle,
} from "../../../src/backend/wallet-state/WalletStateSource"
import {
  archiveObjectName,
  sealBundle,
  sealSidecar,
  sha256OfBase64,
  type SidecarPayload,
} from "../../../src/backend/xmtp/archiveIdentity"

const KEY = new Uint8Array(32).fill(5)
const ADDRESS = "0xacc0untaddress"
const ENV = "testnet"

const REPORT: MergeReport = { contacts: 2, transactions: 3, deposits: 1, withdrawals: 0 }

const sampleBundle = (): WalletStateBundle => ({
  v: 1,
  exportedAtNs: 123,
  account: { completeAddress: ADDRESS, name: "Alice" },
  contacts: [],
  transactions: [],
  deposits: [],
  withdrawals: [],
})

function makeDeps(
  opts: {
    bundle?: WalletStateBundle
    sidecarOverride?: Partial<SidecarPayload>
    previewMerge?: ReturnType<typeof vi.fn>
    merge?: ReturnType<typeof vi.fn>
    accountAddress?: string | null
  } = {},
) {
  const bundleB64 = sealBundle(KEY, opts.bundle ?? sampleBundle())
  const sidecar: SidecarPayload = {
    v: 1,
    exportedAtNs: 123,
    complete: true,
    installationId: "src-device",
    archiveSha256: sha256OfBase64(bundleB64),
    ...opts.sidecarOverride,
  }
  const sealed = sealSidecar(KEY, sidecar)
  const icloud = {
    isICloudAvailable: vi.fn().mockResolvedValue(true),
    stat: vi.fn().mockResolvedValue({ exists: true, sizeBytes: 10 }),
    read: vi.fn(async (_name: string, kind: "archive" | "sidecar") =>
      kind === "sidecar" ? sealed : bundleB64,
    ),
    writePair: vi.fn().mockResolvedValue(undefined),
    getDownloadingStatus: vi.fn().mockResolvedValue("current" as const),
    startDownloading: vi.fn().mockResolvedValue(undefined),
  }
  const fileIO = {
    tempArchivePath: () => "/tmp/ws-r.bin",
    readBase64: vi.fn().mockResolvedValue(bundleB64),
    writeBase64: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  }
  const source = {
    collect: vi.fn(),
    merge: opts.merge ?? vi.fn().mockResolvedValue(REPORT),
    previewMerge: opts.previewMerge ?? vi.fn().mockResolvedValue(REPORT),
    accountAddress: vi
      .fn()
      .mockResolvedValue("accountAddress" in opts ? opts.accountAddress : ADDRESS),
    env: vi.fn().mockResolvedValue(ENV),
  }
  const deps: WalletStateArchiveDeps = {
    source,
    icloud,
    fileIO,
    deriveStateKey: vi.fn().mockResolvedValue(KEY),
    hasDecidedRestore: vi.fn().mockResolvedValue(true),
    now: () => 1000,
    delay: async () => {},
  }
  return { deps, source, icloud, fileIO }
}

const yes = () => vi.fn().mockResolvedValue(true)

describe("WalletStateArchiveService.restore", () => {
  it("returns not-ready when there is no account", async () => {
    const { deps } = makeDeps({ accountAddress: null })
    expect(await new WalletStateArchiveService(deps).restore(yes())).toEqual({ status: "not-ready" })
  })

  it("restores on the happy path: previews the net-new diff, then merges on confirm", async () => {
    const { deps, source } = makeDeps()
    const confirm = yes()
    const out = await new WalletStateArchiveService(deps).restore(confirm)
    expect(out).toEqual({ status: "restored", exportedAtNs: 123, counts: REPORT })
    const preview: RestorePreview = { exportedAtNs: 123, counts: REPORT }
    expect(confirm).toHaveBeenCalledWith(preview)
    expect(source.previewMerge).toHaveBeenCalledOnce()
    expect(source.merge).toHaveBeenCalledOnce()
  })

  it("does not merge when the user declines the confirmation", async () => {
    const { deps, source } = makeDeps()
    const out = await new WalletStateArchiveService(deps).restore(vi.fn().mockResolvedValue(false))
    expect(out).toEqual({ status: "cancelled" })
    expect(source.merge).not.toHaveBeenCalled()
  })

  it("returns no-backup when nothing exists for this account/env", async () => {
    const { deps, icloud } = makeDeps()
    icloud.stat.mockResolvedValue({ exists: false, sizeBytes: 0 })
    expect(await new WalletStateArchiveService(deps).restore(yes())).toEqual({ status: "no-backup" })
  })

  it("returns wrong-network when a backup exists under a different env's name", async () => {
    const { deps, icloud } = makeDeps()
    const sandboxName = archiveObjectName(KEY, ADDRESS, "sandbox")
    icloud.stat.mockImplementation(async (name: string) => ({
      exists: name === sandboxName,
      sizeBytes: 10,
    }))
    expect(await new WalletStateArchiveService(deps).restore(yes())).toEqual({
      status: "wrong-network",
    })
  })

  it("returns not-downloaded when iCloud never finishes downloading", async () => {
    const { deps, icloud, source } = makeDeps()
    icloud.getDownloadingStatus.mockResolvedValue("not-downloaded")
    const out = await new WalletStateArchiveService(deps).restore(yes())
    expect(out).toEqual({ status: "not-downloaded" })
    expect(icloud.startDownloading).toHaveBeenCalled()
    expect(source.merge).not.toHaveBeenCalled()
  })

  it("returns corrupt when the sidecar can't be authenticated", async () => {
    const { deps, source } = makeDeps()
    deps.icloud.read = vi.fn(async (_n: string, kind: "archive" | "sidecar") =>
      kind === "sidecar" ? "tampered-or-wrong-key" : sealBundle(KEY, sampleBundle()),
    )
    expect(await new WalletStateArchiveService(deps).restore(yes())).toEqual({ status: "corrupt" })
    expect(source.merge).not.toHaveBeenCalled()
  })

  it("returns corrupt when the bundle digest doesn't match the sidecar", async () => {
    const { deps, source } = makeDeps({ sidecarOverride: { archiveSha256: "0".repeat(64) } })
    const out = await new WalletStateArchiveService(deps).restore(yes())
    expect(out).toEqual({ status: "corrupt" })
    expect(source.merge).not.toHaveBeenCalled()
  })

  it("returns corrupt when the sealed bundle can't be opened (wrong key / tamper)", async () => {
    // Sidecar commits a digest that matches the stored bytes, but those bytes
    // are not a bundle this key can open → openBundle returns null → corrupt.
    const garbage = Buffer.from("not-a-sealed-bundle").toString("base64")
    const sidecar: SidecarPayload = {
      v: 1,
      exportedAtNs: 123,
      complete: true,
      installationId: "src-device",
      archiveSha256: sha256OfBase64(garbage),
    }
    const sealed = sealSidecar(KEY, sidecar)
    const { deps, source } = makeDeps()
    deps.icloud.read = vi.fn(async (_n: string, kind: "archive" | "sidecar") =>
      kind === "sidecar" ? sealed : garbage,
    )
    expect(await new WalletStateArchiveService(deps).restore(yes())).toEqual({ status: "corrupt" })
    expect(source.merge).not.toHaveBeenCalled()
  })

  it("returns corrupt when the bundle fails the R7a account-binding check", async () => {
    const previewMerge = vi.fn().mockRejectedValue(new WalletStateBindingError("mismatch"))
    const { deps, source } = makeDeps({ previewMerge })
    const out = await new WalletStateArchiveService(deps).restore(yes())
    expect(out).toEqual({ status: "corrupt" })
    expect(source.merge).not.toHaveBeenCalled()
  })

  it("returns corrupt (never a partial apply) when the binding check races to fail at merge time", async () => {
    const merge = vi.fn().mockRejectedValue(new WalletStateBindingError("mismatch"))
    const { deps } = makeDeps({ merge })
    expect(await new WalletStateArchiveService(deps).restore(yes())).toEqual({ status: "corrupt" })
  })
})
