import { migrateXmtpInbox } from "../../storageMigrations/xmtpInbox"
import type { Database } from "../store/database"
import { loadRecords, persistentStore } from "../store/persistentStore"

export interface XmtpInboxRecord {
  inboxId: string
  address?: string
  revokedAtMs?: number
}

export interface XmtpInbox {
  built(address: string): Promise<boolean>
  markBuilt(address: string, inboxId: string): Promise<void>
  revokedAtMs(inboxId: string): Promise<number | undefined>
  setRevokedAtMs(inboxId: string, ms: number | undefined): Promise<void>
}

export function createXmtpInbox({ db }: { db: Database }): XmtpInbox {
  const prefix = "acct/xmtpInbox"
  const store = persistentStore<XmtpInboxRecord>(db, {
    prefix,
    version: 1,
    id: (record) => record.inboxId,
    migrate: (from, w) => migrateXmtpInbox(from, w, { prefix, legacy: db }),
    load: "all",
  })
  const change = (inboxId: string, patch: Partial<XmtpInboxRecord>) =>
    store.apply(inboxId, (current) => ({ ...current, ...patch, inboxId }))
  return {
    async built(address) {
      const lower = address.toLowerCase()
      return (await loadRecords(store.view)).some((record) => record.address === lower)
    },
    markBuilt: async (address, inboxId) =>
      void (await change(inboxId, { address: address.toLowerCase() })),
    revokedAtMs: async (inboxId) => (await store.get(inboxId))?.revokedAtMs,
    setRevokedAtMs: async (inboxId, ms) => void (await change(inboxId, { revokedAtMs: ms })),
  }
}
