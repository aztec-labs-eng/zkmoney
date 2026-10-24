/**
 * The session a retired rollup's database kept: found only while this rollup holds none, and
 * handed to /enter as a ceremony-free key that names no address.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { signOut } from "../src/features/identity/signOut"
import {
  findRetiredSession,
  forgetRetiredSession,
  retiredSession,
} from "../src/platform/auth/retiredSession"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import { setActiveStorageId, storageIdFromSecret } from "../src/platform/storage/activeStorage"
import { setActiveRollup } from "../src/platform/storage/rollupStorage"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../src/platform/storage/walletStorage"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { FakePasskeyCeremony, MemoryStorage } from "./support/fakePasskeyCeremony"
import { testWalletDbs } from "./support/fakeWalletDb"

const dbs = testWalletDbs()
const ACTIVE = sandboxProfile().shared.rollupVersion
const RP = "localhost"
const MAP_KEY = "obsidion.obsidion_web_passkey_identity_map"

function service() {
  return new WebAlphaAuthService({
    storage: new MemoryStorage(),
    rpId: RP,
    ceremony: new FakePasskeyCeremony({ route: "local" }),
    posture: () => "phone",
  })
}

type Created = Awaited<ReturnType<WebAlphaAuthService["createPasskey"]>>

/** Writes `created`'s session and record into `version`'s database, as that rollup's wallet left them. */
async function seedRetired(
  version: string,
  created: Created,
  over: { rpId?: string; isMskRoot?: boolean; msk?: string; usertag?: string } = {},
) {
  const storageId = await storageIdFromSecret(new Uint8Array(created.secretKey.toBuffer()))
  const entry = {
    credentialId: created.credentialId,
    l2Address: `0x${"aa".repeat(32)}`,
    pubkey: created.pubkey,
    prfSlot: created.prfSlot,
    isMskRoot: over.isMskRoot ?? true,
    rpId: over.rpId ?? RP,
    createdAt: 1,
    usertag: over.usertag ?? "alice",
  }
  const state = dbs.db(version).state
  state.set("webwallet.storageId", storageId)
  state.set("webwallet.credentialId", created.credentialId)
  state.set(
    "webwallet.msk",
    JSON.stringify({
      v: 1,
      storageId,
      credentialId: created.credentialId,
      msk: over.msk ?? created.secretKey.toString(),
    }),
  )
  state.set(MAP_KEY, JSON.stringify({ version: 1, entries: { [created.credentialId]: entry } }))
  return storageId
}

async function boot() {
  await closeWalletStore()
  setActiveRollup(ACTIVE)
  await openWalletStore(ACTIVE, { persistent: true })
  await findRetiredSession(RP)
}

beforeEach(() => forgetRetiredSession())

describe("findRetiredSession", () => {
  it("finds the retired rollup's session while this rollup holds none", async () => {
    const created = await service().createPasskey("@alice")
    const storageId = await seedRetired("111", created)
    await boot()
    const found = retiredSession()
    expect(found?.storageId).toBe(storageId)
    expect(found?.credentialId).toBe(created.credentialId)
    expect(found?.msk.toString()).toBe(created.secretKey.toString())
    expect(found?.record.usertag).toBe("alice")
    expect(dbs.db("111").held).toBe(false)
  })

  it("stands aside once this rollup has a session of its own", async () => {
    const created = await service().createPasskey("@alice")
    await seedRetired("111", created)
    await boot()
    setActiveStorageId("own")
    await walletStorage.flush()
    expect(retiredSession()).toBeUndefined()
    await findRetiredSession(RP)
    await walletStorage.commitRemove("webwallet.storageId")
    expect(retiredSession()).toBeUndefined()
  })

  it.each([
    ["a record under another RP", { rpId: "wallet.zk.money" }],
    ["a record that opens no wallet", { isMskRoot: false }],
    ["a key that does not derive its storage id", { msk: `0x${"01".repeat(32)}` }],
  ])("skips %s", async (_, over) => {
    const created = await service().createPasskey("@alice")
    await seedRetired("111", created, over)
    await boot()
    expect(retiredSession()).toBeUndefined()
  })

  it("skips a cache bound to another tuple", async () => {
    const created = await service().createPasskey("@alice")
    await seedRetired("111", created)
    dbs.db("111").state.set("webwallet.credentialId", "another")
    await boot()
    expect(retiredSession()).toBeUndefined()
  })

  it("takes a session two retired rollups agree on, and none when they disagree", async () => {
    const alice = await service().createPasskey("@alice")
    await seedRetired("111", alice)
    await seedRetired("222", alice)
    await boot()
    expect(retiredSession()?.credentialId).toBe(alice.credentialId)
    const bob = await service().createPasskey("@bob")
    await seedRetired("222", bob)
    await boot()
    expect(retiredSession()).toBeUndefined()
  })

  it("skips a retired database another tab holds", async () => {
    const created = await service().createPasskey("@alice")
    await seedRetired("111", created)
    const held = await dbs.open("111", true)
    try {
      await boot()
      expect(retiredSession()).toBeUndefined()
    } finally {
      await held.close()
    }
  })

  it("is gone after a sign-out, which also removes it from the retired database", async () => {
    const created = await service().createPasskey("@alice")
    await seedRetired("111", created)
    await boot()
    await signOut()
    expect(retiredSession()).toBeUndefined()
    expect(dbs.db("111").state.has("webwallet.msk")).toBe(false)
    await findRetiredSession(RP)
    expect(retiredSession()).toBeUndefined()
  })
})

describe("WebAlphaAuthService over a retired session", () => {
  it("answers the cache source with the retired key and no address to anchor on", async () => {
    const auth = service()
    const created = await auth.createPasskey("@alice")
    await seedRetired("111", created)
    await boot()
    const cached = await auth.recoverFromCache()
    expect(cached?.credentialId).toBe(created.credentialId)
    expect(cached?.candidates[created.prfSlot ?? "first"]?.toString()).toBe(
      created.secretKey.toString(),
    )
    expect(cached?.expectedAddress).toBeUndefined()
    expect(cached?.usertag).toBe("alice")
    const [x, y] = await cached!.authProvider.getPubkeys()
    expect(Buffer.concat([x, y]).toString("hex")).toBe(created.pubkey.replace(/^0x/, ""))
  })

  it("is not consulted by a tap's read, nor after a sign-out's fence", async () => {
    const auth = service()
    const created = await auth.createPasskey("@alice")
    await seedRetired("111", created)
    await boot()
    expect(await auth.recoverFromCache({ restore: false })).toBeUndefined()
    auth.lockOut()
    expect(await auth.recoverFromCache()).toBeUndefined()
  })
})
