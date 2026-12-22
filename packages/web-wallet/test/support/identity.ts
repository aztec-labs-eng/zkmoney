import { readIdentity, stageIdentity, type WalletIdentity } from "@obsidion/front-core"
import { activeNamespace, namespaceOf } from "../../src/session/session"
import { seedDeviceKeys, testCore, openedTestSession } from "./page"

const ADDRESS = `0x${"1d".repeat(32)}`

export async function setIdentity(identity?: Partial<WalletIdentity> | null) {
  const { database, device } = testCore()
  const saved = identity ? { address: ADDRESS, claimedAt: 1, ...identity } : null
  await database.write(async (w) => stageIdentity(w, activeNamespace(device).prefix, saved))
  await openedTestSession()?.identity.ready
}

export async function seedOnboarded(identity: Partial<WalletIdentity>, rpId: string) {
  await setIdentity(identity)
  const entry = { rpId, l2Address: identity.address ?? ADDRESS, isMskRoot: true, createdAt: 1 }
  await seedDeviceKeys({
    passkeyMap: JSON.stringify({ version: 1, entries: { cred: entry } }),
  })
}

export function savedIdentity(storageId = testCore().device.get().storageId) {
  return readIdentity(testCore().database.scoped(namespaceOf(storageId).prefix))
}
