import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { accountLocalStorage } from "../../../src/platform/storage/accountLocalStorage"
import { clearActiveStorage, setActiveStorageId } from "../../../src/platform/storage/activeStorage"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../../../src/platform/storage/walletStorage"
import { listGroups, rememberGroup } from "../../../src/features/group/groupStore"
import { listLinkRecords, rememberLink } from "../../../src/features/paylink/linkRecords"
import { loadPotDraft, savePotDraft } from "../../../src/features/paylink/potDraft"

const group = {
  groupId: "g1",
  members: [{ tag: "alice" }, { tag: "bob" }],
  role: "created" as const,
}
const link = {
  fragment: "frag",
  flavor: "split" as const,
  role: "created" as const,
  detail: "2 members",
}
const draft = {
  draftId: "1700000000-ab12cd",
  members: [],
  mode: "multisig" as const,
  threshold: 1,
  seedAmount: "",
  createdAt: 1,
}

/** The namespace follows the saved pointer, so a switch lands once the store has it. */
async function switchAccount(id: string) {
  setActiveStorageId(id)
  await walletStorage.flush()
}

describe("account-scoped pot and group storage", () => {
  beforeEach(async () => {
    await closeWalletStore()
    await openWalletStore("7", { persistent: false })
  })
  afterEach(async () => {
    clearActiveStorage()
    await walletStorage.flush()
  })

  it("keeps one account's pots, groups and draft out of another's", async () => {
    await switchAccount("account-a")
    rememberGroup(accountLocalStorage, group)
    rememberLink(accountLocalStorage, link)
    savePotDraft(accountLocalStorage, draft)

    await switchAccount("account-b")
    expect(listGroups(accountLocalStorage)).toEqual([])
    expect(listLinkRecords(accountLocalStorage)).toEqual([])
    expect(loadPotDraft(accountLocalStorage)).toBeNull()

    await switchAccount("account-a")
    expect(listGroups(accountLocalStorage).map((g) => g.groupId)).toEqual(["g1"])
    expect(listLinkRecords(accountLocalStorage).map((l) => l.fragment)).toEqual(["frag"])
    expect(loadPotDraft(accountLocalStorage)?.draftId).toBe(draft.draftId)
  })

  it("writes under the adapter's namespace so a sign-out wipe covers it", async () => {
    await switchAccount("account-a")
    rememberLink(accountLocalStorage, link)
    await walletStorage.flush()
    expect(walletStorage.keys()).toContain("obsidion.account-a.link-records")
  })
})
