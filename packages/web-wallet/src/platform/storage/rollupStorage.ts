export const DEMO_ROLLUP = "demo"

export const DEVICE_STORAGE_KEYS = [
  "webwallet.endpoints",
  "zkm_bid",
  "webwallet.attribution",
  "webwallet.inbound-invite",
  "webwallet.theme",
] as const
export type DeviceStorageKey = (typeof DEVICE_STORAGE_KEYS)[number]

const storage = () => (typeof localStorage === "undefined" ? undefined : localStorage)

export const deviceStorage = {
  getItem: (key: DeviceStorageKey): string | null => storage()?.getItem(key) ?? null,
  setItem: (key: DeviceStorageKey, value: string): void => storage()?.setItem(key, value),
  removeItem: (key: DeviceStorageKey): void => storage()?.removeItem(key),
}

export const deviceStash = {
  get: deviceStorage.getItem,
  set: deviceStorage.setItem,
  remove: deviceStorage.removeItem,
}
