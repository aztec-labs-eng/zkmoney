import { describe, expect, it } from "vitest"
import faqJson from "../content/faq.json?raw"
import { faqMarkdown, parseFaq, publishedFaq } from "../src/faq"

describe("content/faq.json", () => {
  const entries = parseFaq(faqJson)

  it("has at least one entry", () => {
    expect(entries.length).toBeGreaterThan(0)
  })

  it("asks a question in every entry", () => {
    for (const entry of entries) {
      expect(entry.question.trim().endsWith("?"), `${entry.id}: "${entry.question}"`).toBe(true)
    }
  })

  it("answers every entry", () => {
    for (const entry of entries) {
      expect(entry.answer.trim().length, entry.id).toBeGreaterThan(0)
    }
  })
})

describe("parseFaq", () => {
  const valid = { id: "a-b", status: "draft", question: "Q?", answer: "A." }

  it("accepts a well-formed list", () => {
    expect(parseFaq(JSON.stringify([valid]))).toEqual([valid])
  })

  it("rejects anything that is not a non-empty array", () => {
    expect(() => parseFaq("{}")).toThrow(/non-empty array/)
    expect(() => parseFaq("[]")).toThrow(/non-empty array/)
    expect(() => parseFaq('"x"')).toThrow(/non-empty array/)
  })

  it("rejects an entry that is not an object", () => {
    expect(() => parseFaq(JSON.stringify([valid, "x"]))).toThrow(/entry 1 is not an object/)
    expect(() => parseFaq(JSON.stringify([null]))).toThrow(/entry 0 is not an object/)
  })

  it("rejects a missing or malformed id", () => {
    expect(() => parseFaq(JSON.stringify([{ ...valid, id: undefined }]))).toThrow(/kebab-case/)
    expect(() => parseFaq(JSON.stringify([{ ...valid, id: "Not Kebab" }]))).toThrow(/kebab-case/)
    expect(() => parseFaq(JSON.stringify([{ ...valid, id: "-leading" }]))).toThrow(/kebab-case/)
  })

  it("rejects a missing or unknown status", () => {
    expect(() => parseFaq(JSON.stringify([{ ...valid, status: undefined }]))).toThrow(/status/)
    expect(() => parseFaq(JSON.stringify([{ ...valid, status: "live" }]))).toThrow(/status/)
  })

  it("accepts both statuses", () => {
    expect(parseFaq(JSON.stringify([{ ...valid, status: "published" }]))[0].status).toBe(
      "published",
    )
  })

  it("rejects a duplicate id", () => {
    expect(() => parseFaq(JSON.stringify([valid, valid]))).toThrow(/duplicate id "a-b"/)
  })

  it("rejects a blank question or answer", () => {
    expect(() => parseFaq(JSON.stringify([{ ...valid, question: " " }]))).toThrow(/question/)
    expect(() => parseFaq(JSON.stringify([{ ...valid, answer: "" }]))).toThrow(/answer/)
    expect(() => parseFaq(JSON.stringify([{ ...valid, answer: 3 }]))).toThrow(/answer/)
  })

  it("drops unknown fields", () => {
    expect(parseFaq(JSON.stringify([{ ...valid, extra: 1 }]))).toEqual([valid])
  })
})

describe("publishedFaq", () => {
  it("keeps published entries, in order, and drops drafts", () => {
    const entries = [
      { id: "one", status: "draft", question: "One?", answer: "First." },
      { id: "two", status: "published", question: "Two?", answer: "Second." },
      { id: "three", status: "published", question: "Three?", answer: "Third." },
    ] as const
    expect(publishedFaq([...entries]).map((e) => e.id)).toEqual(["two", "three"])
  })
})

describe("faqMarkdown", () => {
  it("starts with the page title and renders every published question as a heading, in order", () => {
    const md = faqMarkdown([
      { id: "one", status: "published", question: "One?", answer: "First." },
      { id: "two", status: "published", question: "Two?", answer: "Second." },
    ])
    expect(md).toBe("# FAQ\n\n## One?\n\nFirst.\n\n## Two?\n\nSecond.\n")
  })

  it("leaves drafts out", () => {
    const md = faqMarkdown([
      { id: "one", status: "draft", question: "One?", answer: "First." },
      { id: "two", status: "published", question: "Two?", answer: "Second." },
    ])
    expect(md).toBe("# FAQ\n\n## Two?\n\nSecond.\n")
  })

  it("renders only the title when nothing is published", () => {
    expect(faqMarkdown([{ id: "one", status: "draft", question: "One?", answer: "A." }])).toBe(
      "# FAQ\n",
    )
  })

  it("renders the committed FAQ with one heading per published entry", () => {
    const entries = parseFaq(faqJson)
    const md = faqMarkdown(entries)
    const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1])
    expect(headings).toEqual(publishedFaq(entries).map((e) => e.question))
  })
})
