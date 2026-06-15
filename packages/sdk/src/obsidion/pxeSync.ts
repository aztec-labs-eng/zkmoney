/**
 * Trigger a manual PXE sync. `pxe.sync()` exists only on the patched
 * @aztec/pxe@4.3.0 this repo installs (backported `autoSync` patch — see
 * patches/). Production code MUST run against the patched package: the
 * wallet constructs its PXE with `autoSync: false`, so on an unpatched
 * package — where that config key is silently ignored AND `sync()` is
 * missing — proceeding would be a misconfiguration. Fail loudly and point
 * at the patch instead.
 *
 * Sync is strictly on demand: each wallet operation entry point that reads
 * or builds against chain state syncs once on entry (see the manual-sync
 * section in `ObsidionWallet`), and prove paths outside `sendTx` opt in via
 * `proveTxWithProgress`'s `sync` flag. There is no boot-time sync — the
 * patched PXE's `updateContract` syncs internally at its anchor read, which
 * is the only operation that can legitimately run before any consumer-driven
 * sync. Test stubs that exercise syncing wallet methods provide a no-op
 * `sync`.
 */
export async function syncPXE(pxe: { sync?: () => Promise<void> }): Promise<void> {
  const sync = pxe.sync
  if (typeof sync !== "function") {
    throw new Error(
      "PXE.sync() is missing — this wallet requires @aztec/pxe@4.3.0 with the autoSync patch " +
        "(patches/@aztec__pxe@4.3.0.patch). Check pnpm.patchedDependencies and re-run pnpm install.",
    )
  }
  await sync.call(pxe)
}
