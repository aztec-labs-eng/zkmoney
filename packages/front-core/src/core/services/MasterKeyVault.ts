/**
 * `MasterKeyVault` — interface seam through which test-mode key material
 * is read and written. Concrete implementations live in the mobile package
 * (`SecureKeysMasterKeyVault` wraps `SecureKeys.*MasterSecret` / iOS
 * Keychain) so front-core stays free of JSI dependencies.
 *
 * The interface mirrors the three SecureKeys MSK methods that the test
 * path exercises. `delete()` is intentionally omitted — Reset App today
 * calls `SecureKeys.deleteMasterSecret()` directly and that path stays
 * the source of truth. Add `delete()` only when a real consumer needs it.
 *
 * `load()` returns `undefined` (not `null`) when no MSK is present so
 * consumers use a single nullish-check shape. `store(hex)` accepts the
 * same hex-string shape `SecureKeys.storeMasterSecret` already accepts —
 * no Buffer/Uint8Array boundary at this layer.
 */
export interface MasterKeyVault {
  /** Load the stored MSK as hex, or `undefined` if no MSK has been written. */
  load(): Promise<string | undefined>

  /** Persist the MSK as hex. Overwrites any prior value. */
  store(hex: string): Promise<void>

  /** Returns true if `load()` would resolve to a value. */
  exists(): Promise<boolean>
}
