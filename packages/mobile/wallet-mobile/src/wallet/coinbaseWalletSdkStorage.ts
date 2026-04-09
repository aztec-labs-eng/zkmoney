import type { KVStorage } from "@coinbase/wallet-mobile-sdk/build/WalletMobileSDKEVMProvider"

/**
 * Sync key-value store for `@coinbase/wallet-mobile-sdk` (WalletMobileSDKEVMProvider).
 *
 * That SDK defaults to `new MMKV({ id: "mobile_sdk.store" })`, but react-native-mmkv v4
 * only exposes `createMMKV` via Nitro — there is no `MMKV` class, and `createMMKV()`
 * can throw if the native Nitro module is not loaded. Supplying this object skips that
 * path entirely.
 *
 * Data here only backs the SDK’s in-process chain/address cache; AppKit connector
 * session state still uses the main `storage` passed to `createAppKit`.
 */
const backing = new Map<string, string>()

export const coinbaseWalletSdkStorage: KVStorage = {
  set(key: string, value: boolean | string | number | ArrayBuffer): void {
    backing.set(key, typeof value === "string" ? value : String(value))
  },
  getString(key: string): string | undefined {
    return backing.get(key)
  },
  delete(key: string): void {
    backing.delete(key)
  },
}
