/**
 * Storage migration: where builds before the scan cursors moved under `acct/` kept the transfer
 * scan's cursor. The historic import reads it in a retired rollup's database to tell which network
 * the account scanned there. Remove when the rollup migration (ZKM-1625) reads no retired database.
 */
export const LEGACY_TRANSFER_SCAN_CURSOR = "@obsidion/transfer-scan/cursor/v1/"
