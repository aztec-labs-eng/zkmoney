import { describe, expect, it } from "vitest"
import { pdfEnvelope, pdfPayload } from "../../src/prove/tree/payload"
import {
  advanceMime, advancePdfMime, assertMimeComplete, gatherMimeHeaders, mimeHeaderMask, mimeStateCommit, mimeStateFields,
  MIME_HEADER_HINT, MIME_HEADERS,
} from "../../src/prove/tree/mime"
import { planBoundLeaves } from "../../src/prove/tree/boundOrchestrate"
import { mimeBytes, mimeMultipart, mimePart, mimePdfPart, nestedMimeFixture } from "./mimeFixtures"
import { coveredPdfMessage } from "../e2e/message"
import { binaryToBytes, canonicalizeBody, split } from "@obsidion/mail-core"

const headers = 'Content-Type: multipart/mixed; boundary="outer"'
const parse = (parts: string[], options: { preamble?: string; epilogue?: string } = {}) =>
  pdfPayload(headers, mimeBytes(mimeMultipart("outer", parts, options)))!
const text = (body = "Please see the attached invoice.") => mimePart(["Content-Type: text/plain"], body)

describe("complete bounded MIME traversal", () => {
  it("finds one PDF through nested alternatives and authenticates both opaque ends", () => {
    const fixture = nestedMimeFixture()
    const payload = pdfPayload(fixture.headers, fixture.body)!
    expect(payload.bytes).toEqual(fixture.pdf)
    expect(payload.mime.final.parts).toBe(4)
    expect(payload.mime.final.depth).toBe(0)
    expect(mimeStateFields(payload.mime.final)).toHaveLength(54)
    expect(pdfEnvelope(fixture.body, payload)).toEqual(payload.mime)
  })

  it("ignores economic-looking bytes in covers, images, filenames and epilogue", () => {
    const before = text("Total Due GBP 999999.99\r\nIBAN: GB82 WEST 1234 5698 7654 32")
    const image = mimePart(["Content-Type: image/png", "Content-Transfer-Encoding: base64"], "aW1hZ2U=")
    const payload = parse([before, image, mimePdfPart({ headers: [
      'Content-Disposition: attachment; filename="Total Due GBP 888888.88.pdf"',
      "Content-Transfer-Encoding: BASE64", "cOnTeNt-TyPe: application/pdf",
    ] }), text("Total Due USD 777777.77")], { epilogue: "Total Due EUR 666666.66\r\n" })
    expect(payload.mime.final.pdf_count).toBe(1)
    expect(payload.mime.final.parts).toBe(4)
    expect(payload.start).toBeGreaterThan(0)
  })

  it("accepts covers and physical body lines beyond the old prefix limit", () => {
    const payload = parse([text("A".repeat(12000)), mimePdfPart()], { preamble: "P".repeat(1500) })
    expect(payload.start).toBeGreaterThan(13000)
  })

  it("does not reinterpret opaque-body bare LF, lone CR or near-boundary lines as framing", () => {
    const opaque = mimePart(["Content-Type: application/octet-stream", "Content-Transfer-Encoding: binary"],
      "\0\rX\n--outer\nContent-Type: application/pdf\r\n--outer-not-a-delimiter\r\nopaque")
    expect(parse([opaque, mimePdfPart()]).mime.final.parts).toBe(2)
  })

  it("recognizes a valid boundary with arbitrarily long trailing whitespace", () => {
    const body = mimeMultipart("outer", [text(), mimePdfPart()])
      .replace("--outer--\r\n", `--outer--${" \t".repeat(1200)}\r\n`)
    expect(pdfPayload(headers, mimeBytes(body))!.mime.final.parts).toBe(2)
  })

  it("accepts sixteen parts and rejects a seventeenth", () => {
    expect(parse([...Array.from({ length: 15 }, () => text()), mimePdfPart()]).mime.final.parts).toBe(16)
    expect(() => parse([...Array.from({ length: 16 }, () => text()), mimePdfPart()])).toThrow(/sixteen/)
  })

  it("accepts depth three and refuses a deeper subtree", () => {
    const wrap = (name: string, child: string) => mimePart(
      [`Content-Type: multipart/mixed; boundary="${name}"`],
      mimeMultipart(name, [child]).replace(/\r\n$/, ""),
    )
    expect(parse([wrap("level-a", wrap("level-b", mimePdfPart()))]).mime.final.pdf_count).toBe(1)
    expect(() => parse([wrap("level-a", wrap("level-b", wrap("level-c", mimePdfPart())))])).toThrow(/depth three/)
  })

  // A boundary is decided at its own length, so a child that extends its parent, or that its parent
  // extends, is unambiguous until one line satisfies both boundaries; that line is what is refused.
  it.each(["outer-longer", "out"])("accepts a child boundary sharing a prefix with its parent: %s", (inner) => {
    const nested = mimePart([`Content-Type: multipart/mixed; boundary="${inner}"`], mimeMultipart(inner, [mimePdfPart()]))
    expect(parse([nested]).mime.final.pdf_count).toBe(1)
  })
  it.each([
    ["the same boundary", "outer", "--outer\r\n"],
    ["a child the parent's closing line opens", "outer--", "--outer--\r\n"],
  ])("refuses a delimiter line that satisfies two boundaries: %s", (_why, inner, line) => {
    const body = `--outer\r\nContent-Type: multipart/mixed; boundary="${inner}"\r\n\r\n${line}`
    expect(() => pdfPayload(headers, mimeBytes(body))).toThrow(/ambiguous/)
  })

  it("does not let an ancestor boundary terminate an unfinished child", () => {
    const body = `--outer\r\nContent-Type: multipart/mixed; boundary="inner"\r\n\r\n--inner\r\n${text()}\r\n--outer\r\n${mimePdfPart()}\r\n--outer--\r\n`
    expect(() => pdfPayload(headers, mimeBytes(body))).toThrow(/parent boundary/)
  })

  it.each([
    [`--outer--\r\n`, /no body part/],
    [mimeMultipart("outer", [mimePdfPart()]).replace("--outer--\r\n", ""), /closes/],
    [mimeMultipart("outer", [mimePart(["Content-Type: application/pdf", "content-type: text/plain", "Content-Transfer-Encoding: base64"], "QQ==")]), /duplicate/],
    [mimeMultipart("outer", [mimePart(["Content-Type: application/pdf", "Content-Transfer-Encoding: base64", "Content-Transfer-Encoding: base64"], "QQ==")]), /duplicate/],
    [mimeMultipart("outer", [mimePart(["Content-Type: application/pdf"], "QQ==")]), /base64/],
    [mimeMultipart("outer", [mimePart(["Content-Type: message/rfc822"], "opaque"), mimePdfPart()]), /message/],
    [mimeMultipart("outer", [mimePdfPart(), text(), mimePdfPart()]), /multiple/],
  ] as const)("refuses incomplete or competing framing", (body, error) => {
    expect(() => pdfPayload(headers, mimeBytes(body))).toThrow(error)
  })

  it("finds no PDF in a complete multipart text message", () => {
    expect(parse([text(), mimePart(["Content-Type: text/html"], "<p>Invoice</p>")])).toBeNull()
  })

  it("resumes every parser state across every possible two-chunk split", () => {
    const fixture = nestedMimeFixture()
    const payload = pdfPayload(fixture.headers, fixture.body)!
    for (let cut = 0; cut <= fixture.body.length; cut++) {
      const span = { start: payload.start, end: payload.end }
      let state = advanceMime(payload.mime.initial, fixture.body.subarray(0, cut), 0, span)
      state = advanceMime(state, fixture.body.subarray(cut), cut, span)
      expect(state).toEqual(payload.mime.final)
    }
  })

  it("uses the same generic and fast continuation state through wrapped base64", () => {
    const body = mimeBytes(mimeMultipart("outer", [text(), mimePdfPart({ bytes: new Uint8Array(12000).fill(65), wrap: 77 })]))
    const payload = pdfPayload(headers, body)!
    let state = payload.mime.initial
    let fast = 0
    for (const chunk of planBoundLeaves(body, payload).chunks) {
      const bytes = body.subarray(chunk.start, chunk.start + chunk.len)
      const generic = advanceMime(state, bytes, chunk.start, { start: payload.start, end: payload.end })
      if (chunk.kind === "base64") {
        expect(advancePdfMime(state, bytes, chunk.start)).toEqual(generic)
        fast++
      } else expect(chunk.len).toBeLessThanOrEqual(1024)
      state = generic
    }
    expect(fast).toBeGreaterThan(1)
    expect(mimeStateCommit(state)).toBe(mimeStateCommit(payload.mime.final))
    expect(() => assertMimeComplete(state)).not.toThrow()
  })

  it("locates and plans the complete signed integration fixture", () => {
    const pdf = new Uint8Array(6500).fill(65)
    const message = coveredPdfMessage(pdf)
    const envelope = split(message.raw)!
    const body = binaryToBytes(canonicalizeBody(envelope.body, "relaxed"))
    const payload = pdfPayload(envelope.headers, body)!
    expect(payload.bytes).toEqual(pdf)
    expect(payload.mime.final.parts).toBe(6)
    expect(payload.start).toBeGreaterThan(768)
    const chunks = planBoundLeaves(body, payload).chunks
    expect(chunks.some((chunk) => chunk.kind === "base64")).toBe(true)
    expect(chunks.at(-1)!.kind).toBe("final")
    expect(chunks.reduce((n, chunk) => n + chunk.len, 0)).toBe(body.length)
  })
})

describe("gathered header bytes", () => {
  it("lists exactly the bytes the parser reads as headers, in order, within the hint on every chunk", () => {
    const fixture = nestedMimeFixture()
    const payload = pdfPayload(fixture.headers, fixture.body)!
    const span = { start: payload.start, end: payload.end }
    const mask = mimeHeaderMask(payload.mime.initial, fixture.body, span)
    const expected = Array.from(fixture.body).filter((_, i) => mask[i])
    expect(expected.length).toBeGreaterThan(MIME_HEADER_HINT)
    const chunks = planBoundLeaves(fixture.body, payload, mask).chunks
    let state = payload.mime.initial
    const seen: number[] = []
    for (const chunk of chunks) {
      const bytes = fixture.body.subarray(chunk.start, chunk.start + chunk.len)
      if (chunk.kind === "base64") { state = advancePdfMime(state, bytes, chunk.start); continue }
      const gathered = gatherMimeHeaders(state, bytes, chunk.start, span)
      expect(gathered.headers).toHaveLength(MIME_HEADER_HINT)
      expect(gathered.header_len).toBeLessThanOrEqual(MIME_HEADER_HINT)
      seen.push(...gathered.headers.slice(0, gathered.header_len))
      state = advanceMime(state, bytes, chunk.start, span)
    }
    expect(seen).toEqual(expected)
    expect(state.mode).not.toBe(MIME_HEADERS)
  })
})

describe("planning with gathered headers", () => {
  it("plans the same leaves from the payload alone as with the explicit mask, so a handoff re-plan matches", () => {
    const fixture = nestedMimeFixture()
    const payload = pdfPayload(fixture.headers, fixture.body)!
    const mask = mimeHeaderMask(payload.mime.initial, fixture.body, { start: payload.start, end: payload.end })
    const explicit = planBoundLeaves(fixture.body, payload, mask).chunks
    const derived = planBoundLeaves(fixture.body, payload).chunks
    expect(derived).toEqual(explicit)
    expect(derived.length).toBeGreaterThan(planBoundLeaves(fixture.body, undefined).chunks.length)
  })
})
