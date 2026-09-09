import { describe, expect, it } from "vitest"
import {
  parseDkimSignature,
  parseSignedHeaderList,
  parseTagList,
  stripSignatureValue,
} from "../src/tags"

describe("tag list parsing", () => {
  it("reads tags and tolerates a trailing semicolon", () => {
    const parsed = parseTagList("v=1; a=rsa-sha256; d=example.com;")
    expect(parsed.ok && Object.fromEntries(parsed.tags)).toEqual({
      v: "1",
      a: "rsa-sha256",
      d: "example.com",
    })
  })

  it("strips folding whitespace around names and values", () => {
    const parsed = parseTagList("v = 1;\r\n a =\r\n\trsa-sha256")
    expect(parsed.ok && parsed.tags.get("a")).toBe("rsa-sha256")
  })

  it("keeps the whole value when it contains an equals sign", () => {
    const parsed = parseTagList("bh=abc=; b=de/f+g=")
    expect(parsed.ok && parsed.tags.get("bh")).toBe("abc=")
    expect(parsed.ok && parsed.tags.get("b")).toBe("de/f+g=")
  })

  it("rejects a duplicate tag", () => {
    expect(parseTagList("d=a.com; d=b.com")).toMatchObject({ ok: false })
  })

  it("rejects a tag with no value separator", () => {
    expect(parseTagList("v=1; broken")).toMatchObject({ ok: false })
  })

  it("exposes every documented tag", () => {
    const parsed = parseDkimSignature(
      " v=1; a=rsa-sha256; c=relaxed/simple; d=example.com; s=sel; h=from:to;" +
        " bh=BH==; b=B==; l=42; x=1700000000; i=@example.com; q=dns/txt",
    )
    expect(parsed.ok && parsed.tags).toMatchObject({
      version: "1",
      algorithm: "rsa-sha256",
      canonicalization: "relaxed/simple",
      domain: "example.com",
      selector: "sel",
      signedHeaders: "from:to",
      bodyHash: "BH==",
      signature: "B==",
      bodyLength: "42",
      expiry: "1700000000",
      identity: "@example.com",
      queryMethods: "dns/txt",
    })
  })
})

describe("h= list parsing", () => {
  it("lowercases, drops folding whitespace and empty entries", () => {
    expect(parseSignedHeaderList("From :\r\n To::Subject")).toEqual(["from", "to", "subject"])
  })
})

describe("b= value removal", () => {
  const header = (tags: string) => `DKIM-Signature: ${tags}`

  it("empties a trailing b= value", () => {
    expect(stripSignatureValue(header("v=1; bh=AAA; b=SIGNATURE"))).toBe(header("v=1; bh=AAA; b="))
  })

  it("empties a b= value in the middle of the tag list", () => {
    expect(stripSignatureValue(header("v=1; b=SIGNATURE; s=sel"))).toBe(header("v=1; b=; s=sel"))
  })

  it("empties a folded b= value", () => {
    expect(stripSignatureValue(header("v=1; b=AAAA\r\n BBBB\r\n CCCC"))).toBe(header("v=1; b="))
  })

  it("keeps the whitespace the signer hashed around the tag", () => {
    expect(stripSignatureValue(header("v=1;\r\n b\t= SIG"))).toBe(header("v=1;\r\n b\t="))
  })

  it("leaves bh= alone", () => {
    expect(stripSignatureValue(header("bh=BODYHASH; b=SIG"))).toBe(header("bh=BODYHASH; b="))
  })

  it("is not confused by a colon inside h=", () => {
    expect(stripSignatureValue(header("h=from:bcc:to; b=SIG"))).toBe(header("h=from:bcc:to; b="))
  })

  it("empties b= when it is the first tag", () => {
    expect(stripSignatureValue(header("b=SIG; v=1"))).toBe(header("b=; v=1"))
  })
})
