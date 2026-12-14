/**
 * Poseidon2 domains and Card System parameters. The first four and the 1001-1004 block match the
 * Card System's interface notes (`impl-notes/api.md` §1-2). The 2001-2004 block is the wallet's own:
 * it derives secrets from the account secret (MSK), and no other party computes it.
 */
export const DOMAIN_CARD = 1n
export const DOMAIN_TXN = 2n

export const DOMAIN_RECORD = 1001n
export const DOMAIN_COSIG_WITHDRAW = 1002n
export const DOMAIN_COSIG_CARD = 1003n
export const DOMAIN_RECOVER = 1004n

/** The card auth key: `poseidon2([DOMAIN_CARD_AUTH, msk, CARD_AUTH_SALT])`. */
export const DOMAIN_CARD_AUTH = 2001n
/** A Vault's secret key: `poseidon2([DOMAIN_VAULT, msk, index])`. Its keys derive from it. */
export const DOMAIN_VAULT = 2002n
/** A Vault's deploy salt: `poseidon2([DOMAIN_VAULT_SALT, msk, index])`. */
export const DOMAIN_VAULT_SALT = 2003n
/** A Vault's recovery key: `poseidon2([DOMAIN_RECOVERY, msk, index])`. */
export const DOMAIN_RECOVERY = 2004n
/** The application hash a KYC proof commits to. */
export const DOMAIN_APPLICATION = 2005n
/** The account's signed binding of its card auth key. */
export const DOMAIN_BIND = 2006n
/** One card auth key per account, so the salt is fixed. */
export const CARD_AUTH_SALT = 0n

/** Provider numbers in a card key. The simulator is Rain-shaped. */
export const PROVIDER_NO = { rain: 1n, reap: 2n, sim: 1n } as const

/** Vault delays in seconds. A deploy-time flag cannot change them. */
export const REQUEST_WINDOW_SECONDS = 180
export const USER_CHANGE_DELAY_SECONDS = 21_600
export const EXIT_DELAY_SECONDS = 90_000

/** How many Vault indexes a new device scans before it stops. */
export const VAULT_SCAN_LIMIT = 8

/** The card-api and simulator addresses for a local network. */
export const DEFAULT_CARD_API_URL = "http://127.0.0.1:21110"
export const DEFAULT_SIMULATOR_URL = "http://127.0.0.1:21150"
