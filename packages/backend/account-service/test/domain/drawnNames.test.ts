import { describe, expect, it } from "vitest"

import { isRegistrableTag } from "../../src/db/seed/tagShape.js"
import { DRAWN_TAG_SHAPE, randomDrawnTag } from "../../src/services/domain/drawnNames.js"

describe("drawn names", () => {
  it("draws two hyphenated words the wallet's tag rule accepts", () => {
    for (let i = 0; i < 2000; i++) {
      const tag = randomDrawnTag()
      expect(tag).toMatch(DRAWN_TAG_SHAPE)
      expect(isRegistrableTag(tag)).toBe(true)
    }
  })
})
