import { describe, it, expect, vi } from "vitest"

import {
  WalletStateArchiveService,
  type WalletStateArchiveDeps,
} from "../../../src/backend/wallet-state/WalletStateArchiveService"
import type {
  MergeReport,
  WalletStateBundle,
} from "../../../src/backend/wallet-state/WalletStateSource"
import {
  archiveObjectName,
  sealSidecar,
  type SidecarPayload,
} from "../../../src/backend/xmtp/archiveIdentity"

const KEY = new Uint8Array(32).fill(3)
const ADDRESS = "0xacc0untaddress"
const ENV = "testnet"

const EMPTY_REPORT: MergeReport = { contacts: 0, transactions: 0, deposits: 0, withdrawals: 0 }

const bundle = (): WalletStateBundle => ({
  v: 1,
  exportedAtNs: 0,
  account: { completeAddress: ADDRESS, name: "Alice" },
  contacts: [],
  transactions: [],
  deposits: [],
  withdrawals: [],
})

const sidecar = (exportedAtNs: number): SidecarPayload => ({
  v: 1,
  exportedAtNs,
  complete: true,
  installationId: ADDRESS,
  archiveSha256: "deadbeef",
})

function makeDeps(
  opts: {
    existing?: SidecarPayload
    accountAddress?: string | null
    decided?: boolean
  } = {},
) {
  const existing = opts.existing ?? null
  const icloud = {
    isICloudAvailable: vi.fn().mockResolvedValue(true),
    stat: vi.fn().mockResolvedValue({ exists: existing !== null, sizeBytes: existing ? 10 : 0 }),
    read: vi.fn().mockResolvedValue(existing ? sealSidecar(KEY, existing) : ""),
    writePair: vi.fn().mockResolvedValue(undefined),
    getDownloadingStatus: vi.fn().mockResolvedValue("current" as const),
    startDownloading: vi.fn().mockResolvedValue(undefined),
  }
  const fileIO = {
    tempArchivePath: () => "/tmp/ws.bin",
    readBase64: vi.fn().mockResolvedValue(""),
    writeBase64: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  }
  const source = {
    collect: vi.fn().mockResolvedValue(bundle()),
    merge: vi.fn().mockResolvedValue(EMPTY_REPORT),
    previewMerge: vi.fn().mockResolvedValue(EMPTY_REPORT),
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
    hasDecidedRestore: vi.fn().mockResolvedValue(opts.decided ?? true),
    now: () => 1000,
  }
  return { deps, source, icloud, fileIO }
}

describe("WalletStateArchiveService.backup", () => {
  it("returns not-ready when there is no account", async () => {
    const { deps } = makeDeps({ accountAddress: null })
    expect(await new WalletStateArchiveService(deps).backup()).toEqual({ status: "not-ready" })
  })

  it("returns blocked-fresh-device when the restore decision hasn't been made (R6)", async () => {
    const { deps, icloud } = makeDeps({ decided: false })
    expect(await new WalletStateArchiveService(deps).backup()).toEqual({
      status: "blocked-fresh-device",
    })
    expect(icloud.writePair).not.toHaveBeenCalled()
  })

  it("writes the bundle + sidecar pair on the happy path with an env-scoped name", async () => {
    const { deps, source, icloud } = makeDeps()
    const out = await new WalletStateArchiveService(deps).backup()
    const expectedName = archiveObjectName(KEY, ADDRESS, ENV)
    expect(out).toEqual({
      status: "ok",
      name: expectedName,
      exportedAtNs: 1000 * 1_000_000,
    })
    expect(source.collect).toHaveBeenCalledOnce()
    expect(icloud.writePair).toHaveBeenCalledOnce()
    expect(icloud.writePair.mock.calls[0][0]).toBe(expectedName)
  })

  it("refuses (before writing) to overwrite a strictly-newer backup (R5 recency)", async () => {
    const { deps, icloud } = makeDeps({ existing: sidecar(1000 * 1_000_000 + 1) })
    expect(await new WalletStateArchiveService(deps).backup()).toEqual({ status: "refused-older" })
    expect(icloud.writePair).not.toHaveBeenCalled()
  })

  it("overwrites its own older backup when the new snapshot is newer", async () => {
    const { deps, icloud } = makeDeps({ existing: sidecar(1) })
    expect(await new WalletStateArchiveService(deps).backup()).toMatchObject({ status: "ok" })
    expect(icloud.writePair).toHaveBeenCalledOnce()
  })

  it("treats an unauthenticatable existing sidecar as no guard (recency-only) and writes", async () => {
    const { deps, icloud } = makeDeps()
    icloud.stat.mockResolvedValue({ exists: true, sizeBytes: 10 })
    icloud.read.mockResolvedValue("not-a-valid-sealed-sidecar")
    expect(await new WalletStateArchiveService(deps).backup()).toMatchObject({ status: "ok" })
    expect(icloud.writePair).toHaveBeenCalledOnce()
  })

  it("is single-flight — a concurrent call returns in-progress", async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const { deps, icloud } = makeDeps()
    icloud.writePair.mockImplementation(async () => {
      await gate
    })
    const svc = new WalletStateArchiveService(deps)
    const first = svc.backup()
    expect(await svc.backup()).toEqual({ status: "in-progress" })
    release()
    expect(await first).toMatchObject({ status: "ok" })
  })

  it("propagates a typed iCloud error from writePair", async () => {
    const { deps, icloud } = makeDeps()
    icloud.writePair.mockRejectedValue(Object.assign(new Error("no icloud"), { kind: "unavailable" }))
    await expect(new WalletStateArchiveService(deps).backup()).rejects.toMatchObject({
      kind: "unavailable",
    })
  })
})
