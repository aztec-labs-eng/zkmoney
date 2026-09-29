import { describe, expect, it } from "vitest"
import faqJson from "../content/faq.json?raw"
import { assertNoDraftFaq, faqMarkdown, parseFaq, publishedFaq, visibleFaq } from "../src/faq"

const PRODUCTION = { showDrafts: false }
const LOCAL_DEV = { showDrafts: true }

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

describe("assertNoDraftFaq", () => {
  it("accepts published content", () => {
    expect(() => assertNoDraftFaq(faqJson)).not.toThrow()
  })

  it("rejects draft content before it reaches a hosted bundle", () => {
    expect(() =>
      assertNoDraftFaq(
        JSON.stringify([{ id: "unsigned-copy", status: "draft", question: "Q?", answer: "A." }]),
      ),
    ).toThrow(/draft FAQ entries in content\/faq\.json: unsigned-copy/)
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

describe("visibleFaq", () => {
  const entries = [
    { id: "one", status: "draft", question: "One?", answer: "First." },
    { id: "two", status: "published", question: "Two?", answer: "Second." },
  ] as const

  it("is the published subset on a production build", () => {
    expect(visibleFaq([...entries], PRODUCTION).map((e) => e.id)).toEqual(["two"])
  })

  it("is every entry in local development", () => {
    expect(visibleFaq([...entries], LOCAL_DEV).map((e) => e.id)).toEqual(["one", "two"])
  })
})

describe("faqMarkdown on a production build", () => {
  it("starts with the page title and renders every published question as a heading, in order", () => {
    const md = faqMarkdown(
      [
        { id: "one", status: "published", question: "One?", answer: "First." },
        { id: "two", status: "published", question: "Two?", answer: "Second." },
      ],
      PRODUCTION,
    )
    expect(md).toBe("# FAQ\n\n## One?\n\nFirst.\n\n## Two?\n\nSecond.\n")
  })

  it("leaves drafts out, and carries no draft note", () => {
    const md = faqMarkdown(
      [
        { id: "one", status: "draft", question: "One?", answer: "First." },
        { id: "two", status: "published", question: "Two?", answer: "Second." },
      ],
      PRODUCTION,
    )
    expect(md).toBe("# FAQ\n\n## Two?\n\nSecond.\n")
  })

  it("renders only the title when nothing is published", () => {
    expect(
      faqMarkdown([{ id: "one", status: "draft", question: "One?", answer: "A." }], PRODUCTION),
    ).toBe("# FAQ\n")
  })

  it("renders the committed FAQ with one heading per published entry", () => {
    const entries = parseFaq(faqJson)
    const md = faqMarkdown(entries, PRODUCTION)
    const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1])
    expect(headings).toEqual(publishedFaq(entries).map((e) => e.question))
  })
})

describe("faqMarkdown in local development", () => {
  it("labels each draft heading and opens with a note", () => {
    const md = faqMarkdown(
      [
        { id: "one", status: "draft", question: "One?", answer: "First." },
        { id: "two", status: "published", question: "Two?", answer: "Second." },
      ],
      LOCAL_DEV,
    )
    expect(md).toBe(
      "# FAQ\n\n" +
        '_Entries marked "Draft" are not yet published and do not appear on the live site._\n\n' +
        '## One? <span class="dlw-doc-draft">Draft</span>\n\nFirst.\n\n' +
        "## Two?\n\nSecond.\n",
    )
  })

  it("carries no note when nothing is a draft", () => {
    const md = faqMarkdown(
      [{ id: "two", status: "published", question: "Two?", answer: "Second." }],
      LOCAL_DEV,
    )
    expect(md).toBe("# FAQ\n\n## Two?\n\nSecond.\n")
  })

  it("renders the committed FAQ with one heading per entry", () => {
    const entries = parseFaq(faqJson)
    const md = faqMarkdown(entries, LOCAL_DEV)
    const headings = [...md.matchAll(/^## (.+?)(?: <span.*)?$/gm)].map((m) => m[1])
    expect(headings).toEqual(entries.map((e) => e.question))
  })
})
