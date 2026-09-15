/**
 * The circuit's own cases, replayed through the mirror.
 *
 * Every content stream and expected text here is one `pdfText/libs/text/src/tests.nr` proves under
 * `show_figures` or `show_figures_leaf`, so a mirror that drifts from the tokeniser fails here in
 * milliseconds rather than inside a proof.
 */

import { describe, expect, it } from "vitest"

import {
  FIELD_MODULUS,
  H_NONE,
  H_QUOTE,
  H_TJ,
  M_IMG_EI,
  M_LIT,
  M_NUM,
  M_OP,
  M_OUT,
  KEY_END,
  MAX_FONTS,
} from "./constants"
import { scanPage, unpackOps } from "./figures"
import { type FontTable } from "./font"

const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)

/** `/F1` with no rows, so every code reads through WinAnsi. */
const noFonts: FontTable = { fonts: [{ name: 0x4631n, width: 1 }], rows: [] }

/** One simple font named `/F1`, with the rows given as (code, out, adv). */
function oneFont(width: 1 | 2, rows: [number, number, number][]): FontTable {
  return {
    fonts: [{ name: 0x4631n, width }],
    rows: rows.map(([code, out, adv], i) => ({
      key: BigInt(code),
      span: 0,
      out: [out, 0, 0],
      outLen: 1,
      adv,
      hasOut: true,
      nextKey: rows[i + 1] ? BigInt(rows[i + 1]![0]) : KEY_END,
    })),
  }
}

const text = (content: string, table = noFonts) => Array.from(scanPage(bytes(content), table).text)

describe("show_figures, mirrored", () => {
  it("draws a literal string", () => {
    expect(text("BT /F1 12 Tf (Total due) Tj ET")).toEqual([...bytes("Total due")])
  })

  it("reads an octal escape as the byte the classifier matches", () => {
    expect(text("BT /F1 12 Tf (\\243744.00) Tj ET")).toEqual([0xa3, 55, 52, 52, 46, 48, 48])
  })

  it("draws a hex string", () => {
    expect(text("BT /F1 12 Tf <546F74616C> Tj ET")).toEqual([...bytes("Total")])
  })

  it("reads a large kern as a word gap", () => {
    expect(text("BT /F1 12 Tf [(Total)-400(due)-400(\\243744.00)] TJ ET")).toEqual([
      84, 111, 116, 97, 108, 32, 100, 117, 101, 32, 0xa3, 55, 52, 52, 46, 48, 48,
    ])
  })

  it("closes a trailing kern and its array on one byte", () => {
    expect(text("BT /F1 12 Tf [(Total)-400(due)-400] TJ ET")).toEqual([...bytes("Total due")])
  })

  it("reads a Td against the run's width at the font size", () => {
    expect(
      text(
        "BT /F1 12 Tf 1 0 0 1 0 0 Tm (To) Tj 14 0 Td (tal) Tj ET\nBT /F1 3 Tf 1 0 0 1 0 100 Tm (To) Tj 14 0 Td (tal) Tj ET",
      ),
    ).toEqual([...bytes("Total To tal")])
  })

  it("reads a positioning step through the text matrix", () => {
    const table = oneFont(1, [
      [1, 84, 500],
      [2, 97, 500],
      [3, 120, 500],
    ])
    expect(
      text(
        "BT /F1 200 Tf 0.05 0 0 0.05 40 700 Tm <01> Tj 120 0 Td <02> Tj 120 0 Td <03> Tj ET",
        table,
      ),
    ).toEqual([...bytes("Tax")])
  })

  it("decodes a subset font through its table", () => {
    const table = oneFont(1, [
      [1, 0xa3, 500],
      [2, 55, 500],
      [3, 56, 500],
      [4, 57, 500],
    ])
    expect(text("BT /F1 12 Tf <01020304> Tj ET", table)).toEqual([0xa3, 55, 56, 57])
  })

  it("reads two-byte codes under a composite font", () => {
    const table = oneFont(2, [
      [0x0003, 55, 500],
      [0x0004, 56, 500],
    ])
    expect(text("BT /F1 12 Tf <00030004> Tj ET", table)).toEqual([55, 56])
  })

  it("draws nothing from a marked-content dictionary", () => {
    expect(text("/NonStruct <</MCID 0 >>BDC BT /F1 12 Tf (Total) Tj ET")).toEqual([
      ...bytes("Total"),
    ])
  })

  it("skips an inline image whole", () => {
    expect(text("BI /W 2 ID (((\\ EI BT /F1 12 Tf (Total) Tj ET")).toEqual([...bytes("Total")])
  })

  it("reads one glyph per operator as one word", () => {
    const table = oneFont(1, [
      [0x5d, 84, 583],
      [0x82, 111, 500],
    ])
    expect(text("BT /F1 24 Tf 1 0 0 -1 40 60 Tm <5D> Tj 14 0 Td <82> Tj ET", table)).toEqual([
      84, 111,
    ])
  })

  it("reads a figure drawn one glyph at a time whole", () => {
    expect(
      text(
        "BT /F1 10 Tf 40 700 Td (\\243) Tj 5.5 0 Td (1) Tj 5.5 0 Td (,) Tj 2.8 0 Td (3) Tj 5.5 0 Td (5) Tj 5.5 0 Td (0) Tj 5.5 0 Td (.) Tj 2.8 0 Td (6) Tj 5.5 0 Td (5) Tj ET",
      ),
    ).toEqual([0xa3, 49, 44, 51, 53, 48, 46, 54, 53])
  })

  it("parts single glyphs at a move wider than the glyph by the gap", () => {
    expect(text("BT /F1 10 Tf 40 700 Td (a) Tj 8.3 0 Td (b) Tj 5.5 0 Td (c) Tj ET")).toEqual([
      ...bytes("a bc"),
    ])
  })

  it("continues a word through a glyph placed by its own matrix", () => {
    expect(
      text(
        "BT /F1 10 Tf 1 0 0 1 40 700 Tm (1) Tj 1 0 0 1 45.5 700 Tm (2) Tj 1 0 0 1 54 700 Tm (3) Tj ET",
      ),
    ).toEqual([...bytes("12 3")])
  })

  it("parts runs on different baselines", () => {
    expect(text("BT /F1 10 Tf (a) Tj 0 -12 Td (b) Tj ET")).toEqual([...bytes("a b")])
  })

  it("parts a run placed behind the pen", () => {
    expect(text("BT /F1 10 Tf 100 700 Td (a) Tj -50 0 Td (b) Tj ET")).toEqual([...bytes("a b")])
  })

  it("refuses a gap threshold past the pen's range", () => {
    expect(() => text("BT /F1 1000000 Tf 1000000 0 0 1 0 0 Tm (a) Tj ET")).toThrow(
      "gap threshold is outside the pen's range",
    )
  })

  it("reads a quote operator as a word gap", () => {
    expect(text("BT /F1 12 Tf 14 TL (one) Tj (two) ' ET")).toEqual([...bytes("one two")])
  })

  it("falls through to WinAnsi under the first row", () => {
    const table = oneFont(1, [
      [0x50, 0xa3, 500],
      [0x51, 55, 500],
    ])
    expect(text("BT /F1 12 Tf <41> Tj ET", table)).toEqual([65])
  })

  it("parts a label from its value across a large kern", () => {
    expect(text("BT /F1 12 Tf [(Total due)-500(\\243744.00)] TJ ET")).toEqual([
      84, 111, 116, 97, 108, 32, 100, 117, 101, 32, 0xa3, 55, 52, 52, 46, 48, 48,
    ])
  })

  it("reads a small kern as letter spacing", () => {
    expect(text("BT /F1 12 Tf [(W)-80(e)-20(l)-200(l)] TJ ET")).toEqual([...bytes("Well")])
  })

  it("reads the kern threshold off the integer part", () => {
    expect(text("BT /F1 12 Tf [(a)-200.9(b)-201(c)] TJ ET")).toEqual([...bytes("ab c")])
  })

  it("keeps three cells in three operators as three words", () => {
    expect(
      text("BT /F1 9 Tf 40 700 Td (150.00) Tj 60 0 Td (20%) Tj 60 0 Td (150.00) Tj ET"),
    ).toEqual([...bytes("150.00 20% 150.00")])
  })

  it("keeps a figure split across two strings whole", () => {
    expect(text("BT /F1 12 Tf [(1,350)(.65)] TJ ET")).toEqual([...bytes("1,350.65")])
  })

  it("keeps a figure split across two operators whole", () => {
    expect(text("BT /F1 12 Tf (1,350) Tj 30 0 Td (.65) Tj ET")).toEqual([...bytes("1,350.65")])
  })

  it("continues a word across two shows and parts it at a move", () => {
    expect(text("BT /F1 12 Tf (To) Tj (tal) Tj 0 0 Td (due) Tj ET")).toEqual([
      ...bytes("Total due"),
    ])
  })

  it("never doubles a gap and never puts one first", () => {
    expect(text("BT /F1 12 Tf 0 0 Td (Total due: ) Tj (\\243100.00) Tj ET")).toEqual([
      84, 111, 116, 97, 108, 32, 100, 117, 101, 58, 32, 0xa3, 49, 48, 48, 46, 48, 48,
    ])
  })

  it("keeps an account label beside its value", () => {
    expect(
      text(
        "BT 68 625 Td /F1 10 Tf [(Account number)] TJ ET BT 177 625 Td /F1 10 Tf [(12345678)] TJ ET BT 68 601 Td /F1 10 Tf [(Sort code)] TJ ET BT 177 601 Td /F1 10 Tf [(20-00-00)] TJ ET",
      ),
    ).toEqual([...bytes("Account number 12345678 Sort code 20-00-00")])
  })

  it("hints every run with the operator that closes it", () => {
    const { leaves } = scanPage(bytes("BT /F1 12 Tf 14 TL (one) Tj (two) ' ET"), noFonts)
    expect(Array.from(leaves[0]!.runHints.subarray(0, 7))).toEqual([
      H_NONE,
      H_NONE,
      H_NONE,
      H_TJ,
      H_QUOTE,
      H_NONE,
      H_NONE,
    ])
    expect(leaves[0]!.stateIn.hint).toBe(H_NONE)
    expect(leaves[0]!.unmapped).toBe(0)
  })
})

describe("a stream cut into leaves", () => {
  it("carries a string open across the cut, and its hint", () => {
    const { leaves, text: drawn } = scanPage(bytes("BT /F1 12 Tf (Total due) Tj ET"), noFonts, 16)
    expect(leaves).toHaveLength(2)
    expect(leaves[0]!.stateOut.mode).toBe(M_LIT)
    expect(leaves[0]!.stateOut.drawing).toBe(true)
    expect(leaves[0]!.stateOut.hint).toBe(H_TJ)
    expect(Array.from(leaves[0]!.text)).toEqual([...bytes("To")])
    expect(leaves[1]!.stateIn).toEqual(leaves[0]!.stateOut)
    expect(leaves[1]!.runHints[0]).toBe(H_TJ)
    expect(leaves[1]!.stateOut.mode).toBe(M_OUT)
    expect(leaves[1]!.last).toBe(true)
    expect(Array.from(drawn)).toEqual([...bytes("Total due")])
  })

  it("carries an operator open across the cut", () => {
    const { leaves } = scanPage(bytes("/F1 12 Tf (a)  Tj ET"), noFonts, 16)
    expect(leaves[0]!.stateOut.mode).toBe(M_OP)
    expect(leaves[0]!.stateOut.accLen).toBe(1)
    expect(leaves[1]!.text).toHaveLength(0)
  })

  it("carries a kern open across the cut, and the gap it owes", () => {
    const { leaves } = scanPage(bytes("/F1 9 Tf [(a)-400(b)] TJ ET"), noFonts, 16)
    expect(leaves[0]!.stateOut.mode).toBe(M_NUM)
    expect(leaves[0]!.stateOut.numNeg).toBe(true)
    expect(leaves[0]!.stateOut.numInt).toBe(40)
    expect(Array.from(leaves[1]!.text)).toEqual([...bytes(" b")])
  })

  it("ends an inline image cut before its end", () => {
    const { leaves } = scanPage(
      bytes("BI /W 2 ID (((\\ EI BT /F1 12 Tf (Total) Tj ET"),
      noFonts,
      16,
    )
    expect(leaves[0]!.stateOut.mode).toBe(M_IMG_EI)
    expect(leaves[1]!.stateOut.mode).toBe(M_OUT)
    expect(Array.from(leaves[2]!.text)).toEqual([...bytes("Total")])
  })

  it("carries the operand stack and the pen across cuts inside a per-glyph line", () => {
    const { leaves, text: drawn } = scanPage(
      bytes("BT /F1 10 Tf 1 0 0 1 40 700 Tm (a) Tj 5.5 0 Td (b) Tj ET"),
      noFonts,
      16,
    )
    expect(leaves).toHaveLength(4)
    expect(leaves[0]!.stateOut.mode).toBe(M_NUM)
    expect(leaves[1]!.stateOut.scaleFx).toBe(1000)
    expect(leaves[1]!.stateOut.lineX).toBe(40_000_000_000n)
    expect(leaves[2]!.stateOut.drawnTo).toBe(45_000_000_000n)
    expect(leaves[2]!.stateOut.penX).toBe(45_500_000_000n)
    expect(leaves[3]!.stateIn).toEqual(leaves[2]!.stateOut)
    expect(Array.from(drawn)).toEqual([...bytes("ab")])
  })

  it("publishes a pen behind the origin reduced into the field", () => {
    const { leaves } = scanPage(bytes("BT /F1 10 Tf -3 0 Td (a) Tj ET"), noFonts, 16)
    const state = leaves[leaves.length - 1]!.stateOut
    expect(state.lineX).toBe(FIELD_MODULUS - 3_000_000_000n)
    expect(unpackOps(state.ops)).toEqual({ mags: [0, 0, 0, 0, 0, 0], negs: Array(6).fill(false) })
  })

  it("reads a two-byte code cut between its bytes as one glyph", () => {
    const table = oneFont(2, [
      [0x0003, 55, 500],
      [0x0004, 56, 500],
    ])
    const { leaves } = scanPage(bytes("/F1 12 Tf <00030004> Tj ET"), table, 16)
    expect(leaves[0]!.fontOut).toBe(0)
    expect(leaves[0]!.fontIn).toBe(MAX_FONTS)
    expect(leaves[0]!.stateOut.hexHave).toBe(true)
    expect(leaves[0]!.stateOut.codeHave).toBe(false)
    expect(Array.from(leaves[0]!.text)).toEqual([55])
    expect(Array.from(leaves[1]!.text)).toEqual([56])
    expect(leaves[1]!.glyphHints[0]).toBe(1)
    expect(leaves[1]!.unmapped).toBe(0)
  })
})
