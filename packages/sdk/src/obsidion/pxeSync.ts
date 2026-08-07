/**
 * Trigger a manual PXE sync. `autoSync` + the public `pxe.sync()` are native
 * to @aztec/pxe from v5 onward (they were a backported patch on 4.3.0; the
 * patch is gone now that upstream ships them). The wallet constructs its PXE
 * with `autoSync: false`, so `sync()` must exist — an older/unexpected PXE
 * where `sync()` is missing AND `autoSync` is ignored would be a
 * misconfiguration. Fail loudly instead.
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
      "PXE.sync() is missing — this wallet requires @aztec/pxe >= v5 (native autoSync + sync()). " +
        "Check the installed @aztec/pxe version and re-run pnpm install.",
    )
  }
  await sync.call(pxe)
}
