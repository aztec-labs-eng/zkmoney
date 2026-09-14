import { afterEach, describe, expect, it } from "vitest"
import { accountLocalStorage } from "../src/platform/storage/accountLocalStorage"
import { clearActiveStorage, setActiveStorageId } from "../src/platform/storage/activeStorage"
import { listGroups, rememberGroup } from "../src/features/group/groupStore"
import { listLinkRecords, rememberLink } from "../src/features/paylink/linkRecords"
import { loadPotDraft, savePotDraft } from "../src/features/paylink/potDraft"

const group = { groupId: "g1", members: [{ tag: "alice" }, { tag: "bob" }], role: "created" as const }
const link = { fragment: "frag", flavor: "split" as const, role: "created" as const, detail: "2 members" }
const draft = {
  draftId: "1700000000-ab12cd",
  members: [],
  mode: "multisig" as const,
  threshold: 1,
  seedAmount: "",
  createdAt: 1,
}

describe("account-scoped pot and group storage", () => {
  afterEach(() => {
    clearActiveStorage()
    localStorage.clear()
  })

  it("keeps one account's pots, groups and draft out of another's", () => {
    setActiveStorageId("account-a")
    rememberGroup(accountLocalStorage, group)
    rememberLink(accountLocalStorage, link)
    savePotDraft(accountLocalStorage, draft)

    setActiveStorageId("account-b")
    expect(listGroups(accountLocalStorage)).toEqual([])
    expect(listLinkRecords(accountLocalStorage)).toEqual([])
    expect(loadPotDraft(accountLocalStorage)).toBeNull()

    setActiveStorageId("account-a")
    expect(listGroups(accountLocalStorage).map((g) => g.groupId)).toEqual(["g1"])
    expect(listLinkRecords(accountLocalStorage).map((l) => l.fragment)).toEqual(["frag"])
    expect(loadPotDraft(accountLocalStorage)?.draftId).toBe(draft.draftId)
  })

  it("writes under the adapter's namespace so a sign-out wipe covers it", () => {
    setActiveStorageId("account-a")
    rememberLink(accountLocalStorage, link)
    expect(Object.keys(localStorage)).toContain("obsidion.account-a.link-records")
  })
})
