// @vitest-environment node
import { describe, expect, it } from "vitest"
import { createSignupStash } from "../../src/core/registration/signupStash"
import { fakeTabStash } from "./tabStash"

const ORIGIN = "https://wallet.test"
const at = (path: string) => new URL(path, ORIGIN)

const refusing = {
  get: () => null,
  set: () => {
    throw new Error("blocked")
  },
  remove: () => {
    throw new Error("blocked")
  },
}

describe("the signup stash", () => {
  it("scopes an inbound grant to its claim route and takes it out of the URL", () => {
    const tab = fakeTabStash()
    const shown = createSignupStash(tab).stashInbound(at("/claim/Taga?grant=grant-token&x=1"))
    expect(shown?.href).toBe(`${ORIGIN}/claim/Taga?x=1`)
    const reloaded = createSignupStash(tab)
    expect(reloaded.grantToken("taga")).toBe("grant-token")
    expect(reloaded.grantToken("tagb")).toBeUndefined()
  })

  it("leaves a URL that carries no grant as it is", () => {
    expect(createSignupStash(fakeTabStash()).stashInbound(at("/claim/taga"))).toBeUndefined()
  })

  it("drops a grant no claim route scoped", () => {
    const tab = fakeTabStash()
    tab.set("obsidion.name-grant", "used-token")
    const stash = createSignupStash(tab)
    expect(stash.grantToken("new-user")).toBeUndefined()
    expect(tab.get("obsidion.name-grant")).toBeNull()
    stash.stashInbound(at("/claim?grant=used-token"))
    expect(stash.grantToken("new-user")).toBeUndefined()
  })

  it("gives a grant only to its own claim page and bound sign-in", () => {
    const stash = createSignupStash(fakeTabStash())
    stash.stashInbound(at("/claim/Taga?grant=grant-token"))
    const page = (path: string) => stash.pageGrantToken(at(path))
    expect(page("/claim/Taga")).toBe("grant-token")
    expect(page("/enter?handle=taga&bound=1")).toBe("grant-token")
    expect(page("/claim/tagb")).toBeUndefined()
    expect(page("/enter?handle=taga")).toBeUndefined()
    expect(page("/enter")).toBeUndefined()
  })

  it("resumes the drawn tag and the settled one after a reload", () => {
    const tab = fakeTabStash()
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
