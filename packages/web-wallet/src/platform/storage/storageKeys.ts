export const WEB_STORAGE_PREFIX = "obsidion."

export const SIPA_SLOTS_PREFIX = "webwallet.sipa.address."

export const isStoreKey = (key: string): boolean => /^obsidion\.(?:[0-9a-f]+\.)?acct\//.test(key)
export const PASSKEY_IDENTITY_MAP_KEY = "obsidion_web_passkey_identity_map"
