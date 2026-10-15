import { beforeEach, describe, expect, it } from "vitest"
import {
  PENDING_REGISTRATION_STORAGE_KEY,
  PendingRegistrationStore,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { registrationScope } from "../src/features/onboarding/registrationScope"
import { clearActiveStorage, setActiveStorageId } from "../src/platform/storage/activeStorage"
import {
  PASSKEY_IDENTITY_MAP_KEY,
  WEB_STORAGE_PREFIX,
  WebStorageAdapter,
  webStorage,
} from "../src/platform/storage/WebStorageAdapter"
import { walletStorage } from "../src/platform/storage/walletStorage"

const OLD = "old-account"
const NEW = "new-account"

const bind = async (storageId: string | null) => {
  if (storageId) setActiveStorageId(storageId)
  else clearActiveStorage()
  await walletStorage.flush()
}

const under = (storageId: string) =>
  walletStorage.keys().filter((key) => key.startsWith(`${WEB_STORAGE_PREFIX}${storageId}.`))

const RECORD: Omit<PendingRegistrationRecord, "account"> = {
  tag: "river",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  r1Key: { qx: `0x${"55".repeat(32)}`, qy: `0x${"66".repeat(32)}` },
  credentialId: "new-cred",
  l1ChainId: 1,
  sipaAddress: "0x00000000000000000000000000000000000000aa",
  fee: "1",
  beneficiary: "0x00000000000000000000000000000000000000bb",
  depositToken: "0x00000000000000000000000000000000000000cc",
  broadcast: false,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 1,
  fundedAt: undefined,
  fundingTxHash: undefined,
  sweptAt: undefined,
  sweepTxHash: undefined,
  nextAttemptAt: undefined,
  endTime: undefined,
}
const ACCOUNT = "0x00000000000000000000000000000000000000dd"

describe("a WebStorageAdapter pinned to another account", () => {
  beforeEach(() => bind(OLD))

  it("writes under that account while the session stays on the active one", async () => {
    const pinned = new WebStorageAdapter(() => NEW)
    await pinned.setItem("k", "new")
    await webStorage.setItem("k", "old")
    expect(walletStorage.getItem(`${WEB_STORAGE_PREFIX}${NEW}.k`)).toBe("new")
    expect(walletStorage.getItem(`${WEB_STORAGE_PREFIX}${OLD}.k`)).toBe("old")
    expect(await pinned.getItem("k")).toBe("new")
    expect(await webStorage.getItem("k")).toBe("old")
  })

  it("shares the global keys and clears only its own namespace", async () => {
    const pinned = new WebStorageAdapter(() => NEW)
    await pinned.setItem(PASSKEY_IDENTITY_MAP_KEY, "shared")
    await pinned.setItem("k", "new")
    await webStorage.setItem("k", "old")
    expect(await webStorage.getItem(PASSKEY_IDENTITY_MAP_KEY)).toBe("shared")
    await pinned.clear()
    expect(await pinned.getItem("k")).toBeNull()
    expect(await webStorage.getItem("k")).toBe("old")
    expect(await webStorage.getItem(PASSKEY_IDENTITY_MAP_KEY)).toBe("shared")
  })
})

describe("registrationScope", () => {
  beforeEach(() => bind(OLD))

  it("keeps the new account's registration out of the active account's stores", async () => {
    const scope = await registrationScope(NEW, "new-cred")
    expect(scope.credentialId).toBe("new-cred")
    await scope.pendingStore.upsert(ACCOUNT, {}, RECORD)
    await scope.deposits.upsert(
      RECORD.sipaAddress as `0x${string}`,
      { phase: "broadcast", registrationFee: "1" },
      {
        recipientL2Address: RECORD.l2Address,
        messageSecret: `0x${"33".repeat(32)}`,
        recipientHash: `0x${"44".repeat(32)}`,
        recoveryAddress: "",
        l1ChainId: 1,
        amount: "0",
        tokenSymbol: "DAI",
        startTime: 1,
        tokenAddress: RECORD.depositToken as `0x${string}`,
        intent: "registration",
      },
    )
    await scope.nameClaims.put({
      address: RECORD.l2Address,
      handle: "river",
      nameHash: RECORD.nameHash,
      signature: "0x",
      nonce: "1",
      deadline: "2",
    })

    expect(under(NEW)).toHaveLength(3)
    expect(under(OLD)).toHaveLength(0)
    const active = PendingRegistrationStore.get(webStorage)
    await active.reload()
    expect(active.get(ACCOUNT)).toBeNull()
    expect(scope.pendingStore.get(ACCOUNT)?.credentialId).toBe("new-cred")
  })

  it("is what the new account's session reads once it is the active one", async () => {
    const scope = await registrationScope(NEW, "new-cred")
    await scope.pendingStore.upsert(ACCOUNT, {}, RECORD)
    await bind(NEW)
    const active = new PendingRegistrationStore(webStorage)
    await active.load()
    expect(active.current()?.sipaAddress).toBe(RECORD.sipaAddress)
    expect(
      walletStorage.getItem(`${WEB_STORAGE_PREFIX}${NEW}.${PENDING_REGISTRATION_STORAGE_KEY}`),
    ).toBeTruthy()
  })
})
