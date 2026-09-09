import { describe, expect, it } from "vitest"
import { binaryToBytes, encodeBase64 } from "../src/bytes"
import { repairCandidates } from "../src/repair"

/**
 * The footer exactly as Trustifi delivers it. The id is `trustifiTDfooter` in the wire bytes, not
 * the capitalised spelling the vendor documents, and the sentence is per-tenant copy — both are why
 * the matcher keys on the id alone, case-insensitively.
 */
const FOOTER =
  '<br style="clear: both;"> <br style="clear: both;"> <div id="trustifiTDfooter"' +
  ' style="text-align:left !important;width:100% !important;font-size:11px;color:grey;">' +
  "<p><i>This email has been scanned</i></p></div><br/><br/>"

const wrap = (b64: string, width = 76): string => {
  const lines: string[] = []
  for (let at = 0; at < b64.length; at += width) lines.push(b64.slice(at, at + width))
  return lines.join("\r\n")
}

const part = (html: string): string =>
  "----_NmP-7fdbdde8282627be-Part_1\r\n" +
  "Content-Type: text/html; charset=utf-8\r\n" +
  "Content-Transfer-Encoding: base64\r\n\r\n" +
  wrap(encodeBase64(binaryToBytes(html))) +
  "\r\n----_NmP-7fdbdde8282627be-Part_1--\r\n"

const bodies = (body: string) => repairCandidates(body).map((r) => r.body)

describe("a footer the gateway appended inside a base64 part", () => {
  // Real invoice mail ends the template with a run of blank lines, so the reconstruction has to
  // land on the right side of them.
  const HTML = `<html><body><p>Total due: &pound;760.80</p></body>\n</html>\n${"\n".repeat(22)}`

  it("reproduces the signed part byte for byte", () => {
    expect(bodies(part(HTML + FOOTER))).toContain(part(HTML))
  })

  // Which side of the blank run the gateway wrote on is not knowable from the bytes, so bh= picks.
  it("also offers the reading where the blank run was the gateway's", () => {
    expect(bodies(part(HTML + FOOTER))).toContain(part(`${HTML.trimEnd()}\n`))
  })

  it("matches the delivered lower-case id, not the documented one", () => {
    expect(bodies(part(HTML + FOOTER.replace("TDfooter", "TDFooter")))).toContain(part(HTML))
  })

  // base64 pads only the last line, so a block whose tail line is short still has to be replaced
  // whole — otherwise the stripped footer leaves its final line behind.
  it("replaces a block whose last line is shorter than the rest", () => {
    const short = "x".repeat(600)
    expect(bodies(part(short + FOOTER))).toContain(part(short))
  })

  it("leaves a body that never carried the footer alone", () => {
    expect(repairCandidates(part(HTML)).map((r) => r.name)).toEqual(["none"])
  })
})

describe("a footer that was never base64", () => {
  const HTML = "<html><body><p>Total due: 760.80</p>\r\n"
  const head = "----b\r\nContent-Type: text/html\r\n\r\n"

  it("strips it from a part the gateway appended to in the clear", () => {
    expect(bodies(head + HTML + FOOTER + "\r\n----b--\r\n")).toContain(
      head + HTML + "\r\n----b--\r\n",
    )
  })

  // The boundary after the footer is the sender's, not the gateway's: truncating at the footer
  // throws away the rest of the message and no candidate can then hash.
  it("keeps everything after the footer", () => {
    const tail = "\r\n----b\r\nContent-Type: application/pdf\r\n\r\nJVBERi0=\r\n----b--\r\n"
    expect(bodies("head\r\n" + FOOTER + tail)).toContain("head\r\n" + tail)
  })
})
