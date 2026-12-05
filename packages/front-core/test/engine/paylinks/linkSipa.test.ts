// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
import { describe, expect, it } from "vitest"
import { encodeLinkSipaLink, type LinkSipaLink } from "@obsidion/sdk"
import {
  LINK_SIPA_STASH_KEY,
  clearLinkSipa,
  peekLinkSipa,
  stashLinkSipa,
} from "../../../src/engine/paylinks/linkSipa"
import type { TabStash } from "../../../src/engine/page/page"

/** A tab stash over a map. */
function fakeTabStash(): TabStash {
  const map = new Map<string, string>()
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    remove: (key) => void map.delete(key),
  }
}

const link = (key: `0x${string}`): LinkSipaLink => ({
  key,
  funder: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  expiry: 1_900_000_000n,
})
const A = encodeLinkSipaLink(link(`0x${"11".repeat(32)}`))
const B = encodeLinkSipaLink(link(`0x${"22".repeat(32)}`))

describe("link SIPA stash", () => {
  it("hands back the stashed link, decoded", () => {
    const stash = fakeTabStash()
    stashLinkSipa(stash, A)
    expect(peekLinkSipa(stash)).toEqual({ fragment: A, link: link(`0x${"11".repeat(32)}`) })
  })

  it("reads a value that is no link as no link", () => {
    const stash = fakeTabStash()
    expect(peekLinkSipa(stash)).toBeNull()
    stash.set(LINK_SIPA_STASH_KEY, "not-a-link")
    expect(peekLinkSipa(stash)).toBeNull()
  })

  it("a settled link's clear leaves a newer link in place", () => {
    const stash = fakeTabStash()
    stashLinkSipa(stash, A)
    stashLinkSipa(stash, B)
    clearLinkSipa(stash, A)
    expect(peekLinkSipa(stash)?.fragment).toBe(B)
    clearLinkSipa(stash, B)
    expect(peekLinkSipa(stash)).toBeNull()
  })
})
