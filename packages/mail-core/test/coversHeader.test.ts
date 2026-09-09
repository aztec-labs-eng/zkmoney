import { describe, expect, it } from "vitest"
import { coversHeader } from "../src/verify"
import type { DkimResult } from "../src/types"

/** Only the h= list matters here, so the rest of the result is filler. */
const withH = (h: string | null): DkimResult =>
  ({ tags: { signedHeaders: h } } as unknown as DkimResult)

describe("whether a signature covers a header", () => {
  // Real senders sign it. Google, SES and SendGrid all do, and two of the three oversign it.
  it("sees Content-Type however the sender cased or repeated it", () => {
    expect(
      coversHeader(
        withH("Message-ID:Date:Subject:From:To:MIME-Version:Content-Type"),
        "content-type",
      ),
    ).toBe(true)
    expect(
      coversHeader(withH("content-type:date:from:to:cc:content-type:date:from"), "content-type"),
    ).toBe(true)
  })

  // The boundary is in Content-Type, so a signature without it signs the bytes while leaving how
  // they divide into parts to whoever relayed them.
  it("says no when the list omits it", () => {
    expect(coversHeader(withH("from:to:subject:date"), "content-type")).toBe(false)
  })

  it("says no when there is no list at all", () => {
    expect(coversHeader(withH(null), "content-type")).toBe(false)
  })
})
