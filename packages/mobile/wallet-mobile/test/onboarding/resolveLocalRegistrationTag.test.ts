/**
 * Adoption gate: an on-chain nameHash may only become the user's identity when a locally-held
 * tag hashes to it. These pin the match itself and the source ordering — a cheap record hit must
 * not pay for storage reads, and a broken source must not fail the lookup.
 */

import { describe, expect, it, vi } from "vitest"
import { composeWireNameHash } from "@obsidion/front-core"

import {
  matchLocalTag,
  resolveLocalRegistrationTag,
} from "../../src/onboarding/resolveLocalRegistrationTag"

const ENS_DOMAIN = "oxidestaging.eth"
const hashOf = (tag: string) => composeWireNameHash(tag, ENS_DOMAIN)

describe("matchLocalTag", () => {
  it("returns the candidate whose wire nameHash matches", () => {
    expect(matchLocalTag(hashOf("bob"), ENS_DOMAIN, ["alice", "bob", "carol"])).toBe("bob")
  })

  it("normalizes candidates before hashing", () => {
    expect(matchLocalTag(hashOf("bob"), ENS_DOMAIN, ["@BOB"])).toBe("bob")
  })

  it("ignores empty and absent candidates", () => {
    expect(matchLocalTag(hashOf("bob"), ENS_DOMAIN, ["", null, undefined])).toBeNull()
  })

  it("returns null when nothing local hashes to the name", () => {
    expect(matchLocalTag(hashOf("stranger"), ENS_DOMAIN, ["alice", "bob"])).toBeNull()
  })

  it("matches a raw-cased local tag, and answers in the form that keeps matching", () => {
    // A registration cannot be mixed-case: composeWireNameHash folds, so a source still holding
    // "Bob" reaches the same node as "bob" and the adopted identity is the folded form.
    expect(hashOf("Bob")).toBe(hashOf("bob"))
    expect(matchLocalTag(hashOf("bob"), ENS_DOMAIN, ["Bob"])).toBe("bob")
  })
})

describe("resolveLocalRegistrationTag", () => {
  it("settles on the record's own tag without touching storage", async () => {
    const profileTag = vi.fn(async () => "alice")
    const keychainTags = vi.fn(async () => ["alice"])
    const tag = await resolveLocalRegistrationTag(hashOf("bob"), ENS_DOMAIN, {
      recordTag: "bob",
      profileTag,
      keychainTags,
    })
    expect(tag).toBe("bob")
    expect(profileTag).not.toHaveBeenCalled()
    expect(keychainTags).not.toHaveBeenCalled()
  })

  it("falls through to the profile store, then the keychain map", async () => {
    const keychainTags = vi.fn(async () => ["dave", "erin"])
    expect(
      await resolveLocalRegistrationTag(hashOf("dave"), ENS_DOMAIN, {
        recordTag: "bob",
        profileTag: async () => "carol",
        keychainTags,
      }),
    ).toBe("dave")
    expect(keychainTags).toHaveBeenCalledTimes(1)

    expect(
      await resolveLocalRegistrationTag(hashOf("carol"), ENS_DOMAIN, {
        recordTag: "bob",
        profileTag: async () => "carol",
        keychainTags,
      }),
    ).toBe("carol")
  })

  it("keeps looking when a source throws", async () => {
    const tag = await resolveLocalRegistrationTag(hashOf("erin"), ENS_DOMAIN, {
      recordTag: "bob",
      profileTag: async () => {
        throw new Error("storage down")
      },
      keychainTags: async () => ["erin"],
    })
    expect(tag).toBe("erin")
  })

  it("returns null when no local source maps the hash", async () => {
    expect(
      await resolveLocalRegistrationTag(hashOf("stranger"), ENS_DOMAIN, {
        recordTag: "bob",
        profileTag: async () => null,
        keychainTags: async () => [],
      }),
    ).toBeNull()
  })
})
