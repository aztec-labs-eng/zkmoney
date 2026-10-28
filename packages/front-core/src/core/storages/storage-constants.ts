export const CONTACT_STORAGE_KEY = "obsidion_contacts"
export const NETWORK_STORAGE_KEY = "obsidion_network"
export const TOKENS_LOCAL_STORAGE_KEY = "obsidion_tokens"
export const ISSUED_CONNECT_STORAGE_KEY = "obsidion_issued_connects"
export const PENDING_CONNECT_BACK_STORAGE_KEY = "obsidion_pending_connect_backs"
export const NAME_CLAIM_STORAGE_KEY = "obsidion_name_claims"
export const BACKUP_ROTATION_STORAGE_KEY = "obsidion_backup_rotation"
export const PREVIOUS_ACCOUNT_WATCH_STORAGE_KEY = "obsidion_previous_account_watch"
export const REQUEST_STORAGE_KEY = "obsidion.payment-requests.v1"
/** Per-pot key prefix; the pot escrow address follows the colon. v2 rows carry the whole proposal;
 * v1 rows (a payout list) are never read. */
export const POT_SIGNATURE_STORAGE_PREFIX = "obsidion.pot-signatures.v2:"
/** Per-pot key prefix for members' join attestations. */
export const POT_JOIN_STORAGE_PREFIX = "obsidion.pot-joins.v1:"
/** Per-pot key prefix for members' payout tickets (pots that save). */
export const POT_TICKET_STORAGE_PREFIX = "obsidion.pot-tickets.v1:"
/** Per-group key prefix; the group's local id follows the colon. */
export const GROUP_LEDGER_STORAGE_PREFIX = "obsidion.group-ledger.v1:"

/**
 * Default local prune horizon (7 days). Bounds how long after minting a code a
 * connect-back can still be matched — generous so an offline scanner's
 * eventually-delivered connect-back still lands.
 */
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
