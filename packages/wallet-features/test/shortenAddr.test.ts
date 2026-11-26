import { describe, expect, it } from "vitest"
import { shortenAddressSm } from "../src/shortenAddr"

describe("shortenAddressSm", () => {
  it("should shorten address", () => {
    expect(
      shortenAddressSm("0x2b9d7dc8dea863ae525610940367c386cdbad3e4c693802e0d9cb5c0509e5380"),
    ).toBe("0x2b9d...5380")
  })
})
