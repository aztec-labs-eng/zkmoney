import { describe, expect, it } from "vitest"
import { normalize } from "viem/ens"

import { isRegistrableTag } from "../src/db/seed/tagShape.js"
import { DRAWN_TAG_SHAPE, DRAWN_WORDS, randomDrawnTag } from "../src/services/domain/drawnNames.js"

describe("drawn names", () => {
  it("draws tags the wallet's tag rule and ENS normalization accept unchanged", () => {
    for (let i = 0; i < 500; i++) {
      const tag = randomDrawnTag()
      expect(tag).toMatch(DRAWN_TAG_SHAPE)
      expect(isRegistrableTag(tag)).toBe(true)
      expect(normalize(tag)).toBe(tag)
    }
  })

  it("keeps the word lists plain, distinct and short", () => {
    for (const words of [DRAWN_WORDS.adjectives, DRAWN_WORDS.nouns]) {
      expect(new Set(words).size).toBe(words.length)
      for (const word of words) expect(word).toMatch(/^[a-z]{2,8}$/)
    }
  })
})
