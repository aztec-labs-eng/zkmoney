// NOTE: the `transfer_events` table was dropped in migration 003_drop_transfers.sql
// when the XMTP DM flow replaced sender-discovery's fund-announcement path.
// `device_keys` is managed outside Drizzle via the raw `pg` `DeviceKeyStore`
// in `src/stores/DeviceKeyStore.ts`, so this schema file is intentionally empty.

export {}
