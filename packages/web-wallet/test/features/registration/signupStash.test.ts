// @vitest-environment node
import { describe, expect, it } from "vitest"
import { createSignupStash } from "../../../src/features/registration/signupStash"

/** A tab's stash over memory: what one tab keeps across its reloads. */
function tabStash() {
  const entries = new Map<string, string>()
  return {
    entries,
    get: (key: string) => entries.get(key) ?? null,
    set: (key: string, value: string) => void entries.set(key, value),
    remove: (key: string) => void entries.delete(key),
  }
}

const refusing = {
  get: () => null,
  set: () => {
    throw new Error("blocked")
  },
  remove: () => {
    throw new Error("blocked")
  },
}

const ORIGIN = "https://wallet.example"
const at = (path: string) => new URL(path, ORIGIN)

describe("the signup stash", () => {
  it("scopes an inbound grant to its claim route and takes it out of the URL", () => {
    const tab = tabStash()
    const bare = createSignupStash(tab).stashInbound(at("/claim/Taga?grant=grant-token"))
    expect(bare?.search).toBe("")
    expect(bare?.pathname).toBe("/claim/Taga")
    const reloaded = createSignupStash(tab)
    expect(reloaded.grantToken("taga")).toBe("grant-token")
    expect(reloaded.grantToken("tagb")).toBeUndefined()
  })

  it("leaves a URL with no grant as it is", () => {
    expect(createSignupStash(tabStash()).stashInbound(at("/claim/Taga"))).toBeUndefined()
  })

  it("drops a grant no claim route scoped", () => {
    const tab = tabStash()
    tab.set("obsidion.name-grant", "used-token")
    const stash = createSignupStash(tab)
    expect(stash.grantToken("new-user")).toBeUndefined()
    expect(tab.get("obsidion.name-grant")).toBeNull()
    stash.stashInbound(at("/claim?grant=used-token"))
    expect(stash.grantToken("new-user")).toBeUndefined()
  })

  it("gives a grant only to its own claim page and bound sign-in", () => {
    const stash = createSignupStash(tabStash())
    stash.stashInbound(at("/claim/Taga?grant=grant-token"))
    const page = (path: string) => stash.pageGrantToken(at(path))
    expect(page("/claim/Taga")).toBe("grant-token")
    expect(page("/enter?handle=taga&bound=1")).toBe("grant-token")
    expect(page("/claim/tagb")).toBeUndefined()
    expect(page("/enter?handle=taga")).toBeUndefined()
    expect(page("/enter")).toBeUndefined()
  })

  it("resumes the drawn tag and the settled one after a reload", () => {
    const tab = tabStash()
    const stash = createSignupStash(tab)
    stash.setDrawnOffer("drawn")
    stash.setChosenTag({ tag: "mine", route: "paid" })
    stash.setTagDraft("min")
    expect(createSignupStash(tab).state.get()).toEqual({
      grant: undefined,
      drawnOffer: "drawn",
      chosenTag: { tag: "mine", route: "paid" },
      tagDraft: "min",
    })
  })

  it("keeps the page's values where the tab's storage refuses them", () => {
    const stash = createSignupStash(refusing)
    stash.stashDrawnGrant("drawn", "token")
    stash.setDrawnOffer("drawn")
    expect(stash.grantToken("drawn")).toBe("token")
    expect(stash.state.get().drawnOffer).toBe("drawn")
  })
})
