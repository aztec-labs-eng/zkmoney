import { describe, expect, it } from "vitest"
import { binaryToBytes } from "../src/bytes"
import {
  canonicalizeBody,
  canonicalizeHeaderField,
  parseCanonicalization,
} from "../src/canonicalize"
import { parseMessage } from "../src/message"

/** RFC 6376 3.4.5, the worked example every implementation is expected to reproduce. */
const RFC_EXAMPLE = "A: X\r\nB : Y\t\r\n\tZ  \r\n\r\n C \r\nD \t E\r\n\r\n\r\n"

function headerBlock(text: string, canonicalization: "simple" | "relaxed"): string {
  return parseMessage(binaryToBytes(text))
    .headers.map((header) => canonicalizeHeaderField(header.raw, canonicalization) + "\r\n")
    .join("")
}

function body(text: string): string {
  return parseMessage(binaryToBytes(text)).body
}

describe("RFC 6376 3.4.5 example", () => {
  it("canonicalizes headers relaxed", () => {
    expect(headerBlock(RFC_EXAMPLE, "relaxed")).toBe("a:X\r\nb:Y Z\r\n")
  })

  it("canonicalizes headers simple", () => {
    expect(headerBlock(RFC_EXAMPLE, "simple")).toBe("A: X\r\nB : Y\t\r\n\tZ  \r\n")
  })

  it("canonicalizes the body relaxed", () => {
    expect(canonicalizeBody(body(RFC_EXAMPLE), "relaxed")).toBe(" C\r\nD E\r\n")
  })

  it("canonicalizes the body simple", () => {
    expect(canonicalizeBody(body(RFC_EXAMPLE), "simple")).toBe(" C \r\nD \t E\r\n")
  })
})

describe("relaxed header canonicalization", () => {
  it("lowercases the field name", () => {
    expect(canonicalizeHeaderField("SuBJect: Hi", "relaxed")).toBe("subject:Hi")
  })

  it("unfolds continuation lines and collapses the folding whitespace", () => {
    expect(canonicalizeHeaderField("Subject: one\r\n  two\r\n\tthree", "relaxed")).toBe(
      "subject:one two three",
    )
  })

  it("collapses runs of spaces and tabs to one space", () => {
    expect(canonicalizeHeaderField("Subject: a \t\t b", "relaxed")).toBe("subject:a b")
  })

  it("deletes whitespace on both sides of the colon", () => {
    expect(canonicalizeHeaderField("Subject \t :   value", "relaxed")).toBe("subject:value")
  })

  it("deletes trailing whitespace on the value", () => {
    expect(canonicalizeHeaderField("Subject: value \t ", "relaxed")).toBe("subject:value")
  })

  it("reduces a whitespace-only value to nothing", () => {
    expect(canonicalizeHeaderField("Subject:   \t", "relaxed")).toBe("subject:")
  })

  it("keeps a value that is already canonical", () => {
    expect(canonicalizeHeaderField("subject:value", "relaxed")).toBe("subject:value")
  })
})

describe("simple header canonicalization", () => {
  it("passes the field through untouched", () => {
    const raw = "SuBJect:  one \r\n\ttwo  "
    expect(canonicalizeHeaderField(raw, "simple")).toBe(raw)
  })
})

describe("simple body canonicalization", () => {
  it("canonicalizes an empty body to a single CRLF", () => {
    expect(canonicalizeBody("", "simple")).toBe("\r\n")
  })

  it("canonicalizes a body of empty lines to a single CRLF", () => {
    expect(canonicalizeBody("\r\n\r\n\r\n", "simple")).toBe("\r\n")
  })

  it("strips trailing empty lines down to one CRLF", () => {
    expect(canonicalizeBody("hello\r\n\r\n\r\n", "simple")).toBe("hello\r\n")
  })

  it("adds the missing final CRLF", () => {
    expect(canonicalizeBody("hello", "simple")).toBe("hello\r\n")
  })

  it("leaves interior whitespace and empty lines alone", () => {
    expect(canonicalizeBody("a  b\t\r\n\r\nc \r\n", "simple")).toBe("a  b\t\r\n\r\nc \r\n")
  })
})

describe("relaxed body canonicalization", () => {
  it("canonicalizes an empty body to the null input, not a CRLF", () => {
    expect(canonicalizeBody("", "relaxed")).toBe("")
    expect(canonicalizeBody("\r\n\r\n", "relaxed")).toBe("")
  })

  it("collapses whitespace runs and drops trailing whitespace per line", () => {
    expect(canonicalizeBody("a \t b  \r\nc\t\r\n", "relaxed")).toBe("a b\r\nc\r\n")
  })

  it("keeps interior empty lines", () => {
    expect(canonicalizeBody("a\r\n\r\nb\r\n", "relaxed")).toBe("a\r\n\r\nb\r\n")
  })

  it("strips trailing empty lines and adds the missing final CRLF", () => {
    expect(canonicalizeBody("a\r\n\r\n\r\n", "relaxed")).toBe("a\r\n")
    expect(canonicalizeBody("a", "relaxed")).toBe("a\r\n")
  })
})

describe("c= parsing", () => {
  it("defaults to simple/simple", () => {
    expect(parseCanonicalization(null)).toEqual({ header: "simple", body: "simple" })
    expect(parseCanonicalization("")).toEqual({ header: "simple", body: "simple" })
  })

  it("treats a lone value as the header algorithm", () => {
    expect(parseCanonicalization("relaxed")).toEqual({ header: "relaxed", body: "simple" })
  })

  it("reads both halves, ignoring case and folding whitespace", () => {
    expect(parseCanonicalization("Relaxed/\r\n SIMPLE")).toEqual({
      header: "relaxed",
      body: "simple",
    })
  })

  it("rejects unknown algorithms", () => {
    expect(parseCanonicalization("relaxed/loose")).toBeNull()
    expect(parseCanonicalization("simple/simple/simple")).toBeNull()
  })
})

describe("message splitting", () => {
  it("normalises bare LF line endings to CRLF", () => {
    const message = parseMessage(binaryToBytes("From: a@b.com\nSubject: hi\n\nbody\n"))
    expect(message.headers.map((header) => header.raw)).toEqual(["From: a@b.com", "Subject: hi"])
    expect(message.body).toBe("body\r\n")
  })

  it("keeps folded fields whole", () => {
    const message = parseMessage(binaryToBytes("Subject: one\r\n two\r\n\r\nbody\r\n"))
    expect(message.headers).toHaveLength(1)
    expect(message.headers[0]!.raw).toBe("Subject: one\r\n two")
  })

  it("treats a message with no blank line as headers only", () => {
    const message = parseMessage(binaryToBytes("Subject: hi\r\n"))
    expect(message.body).toBe("")
  })
})
