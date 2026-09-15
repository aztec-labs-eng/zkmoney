import { deflateSync } from "node:zlib"

/** Synthetic PDF bytes only; no supplier documents or financial data are stored in these fixtures. */
export function classicPdf(
  bodies: readonly (string | Uint8Array)[],
  beforeXref = "",
  trailer = "",
): Uint8Array {
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")]
  let length = parts[0]!.length
  const offsets: number[] = []
  bodies.forEach((body, i) => {
    offsets.push(length)
    const bytes = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ])
    parts.push(bytes)
    length += bytes.length
  })
  parts.push(Buffer.from(beforeXref, "latin1"))
  length += Buffer.byteLength(beforeXref, "latin1")
  let tail = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) tail += `${String(offset).padStart(10, "0")} 00000 n \n`
  tail += `trailer\n<</Size ${
    bodies.length + 1
  }/Root 1 0 R${trailer}>>\nstartxref\n${length}\n%%EOF\n`
  parts.push(Buffer.from(tail, "latin1"))
  return new Uint8Array(Buffer.concat(parts))
}

export const contentStream = (value: string, extra = ""): Uint8Array => {
  const bytes = deflateSync(Buffer.from(value, "latin1"))
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(`<</Length ${bytes.length}/Filter/FlateDecode${extra}>>\nstream\n`, "latin1"),
      bytes,
      Buffer.from("\nendstream", "latin1"),
    ]),
  )
}

export const TWO_PAGE_BODIES = [
  "<</Type/Catalog/Pages 2 0 R>>",
  "<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2/Resources<</Font<</F1 4 0 R>>>>>>",
  "<</Type/Page/Parent 2 0 R/Contents 5 0 R>>",
  "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  contentStream("BT /F1 12 Tf (Subtotal GBP 100.00) Tj ET"),
  "<</Type/Page/Parent 2 0 R/Contents 7 0 R>>",
  contentStream("BT /F1 12 Tf (Total GBP 120.00) Tj ET"),
] as const

const pad10 = (n: number) => String(n).padStart(10, "0")

/** Bodies as `classicPdf` writes them, with `xref` at the returned offset and no trailer yet. */
function objectSection(bodies: readonly (string | Uint8Array)[], from = 1) {
  const parts: Buffer[] = []
  const offsets: number[] = []
  let length = 0
  bodies.forEach((body, i) => {
    offsets.push(length)
    const bytes = Buffer.concat([
      Buffer.from(`${from + i} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ])
    parts.push(bytes)
    length += bytes.length
  })
  return { bytes: Buffer.concat(parts), offsets }
}

/**
 * A PDF written once, then updated in place: the update redefines `updates` (object number to its
 * new body) after the original section, and its table lists only those objects, in subsections of
 * consecutive numbers, with `/Prev` naming the original table. `size` overrides the update
 * trailer's `/Size`, which a producer may write without regard to the file.
 */
export function incrementalPdf(
  bodies: readonly (string | Uint8Array)[],
  updates: ReadonlyMap<number, string | Uint8Array>,
  size?: number,
): Uint8Array {
  const original = classicPdf(bodies)
  const originalText = Buffer.from(original).toString("latin1")
  const firstXref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(originalText)![1])
  const nums = [...updates.keys()].sort((a, b) => a - b)
  const parts: Buffer[] = [Buffer.from(original)]
  let length = original.length
  const at = new Map<number, number>()
  for (const num of nums) {
    const body = updates.get(num)!
    const bytes = Buffer.concat([
      Buffer.from(`${num} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ])
    at.set(num, length)
    parts.push(bytes)
    length += bytes.length
  }
  let tail = "xref\n"
  for (let i = 0; i < nums.length; ) {
    let j = i
    while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++
    tail += `${nums[i]} ${j - i + 1}\n`
    for (let k = i; k <= j; k++) tail += `${pad10(at.get(nums[k]!)!)} 00000 n \n`
    i = j + 1
  }
  tail += `trailer\n<</Size ${size ?? bodies.length + 1}/Root 1 0 R/Prev ${firstXref}>>\n`
  tail += `startxref\n${length}\n%%EOF\n`
  parts.push(Buffer.from(tail, "latin1"))
  return new Uint8Array(Buffer.concat(parts))
}

/**
 * A PDF whose cross-reference is a `/Type /XRef` stream. Objects numbered in `members` are written
 * into one object stream (the next object number) instead of the file; the XRef stream is the
 * object after that. `predictor` writes the rows under PNG Up, as most producers do.
 */
export function xrefStreamPdf(
  bodies: readonly (string | Uint8Array)[],
  members: readonly number[] = [],
  predictor = false,
): Uint8Array {
  const parts = [Buffer.from("%PDF-1.5\n", "latin1")]
  let length = parts[0]!.length
  const offsets = new Map<number, number>()
  bodies.forEach((body, i) => {
    const num = i + 1
    if (members.includes(num)) return
    offsets.set(num, length)
    const bytes = Buffer.concat([
      Buffer.from(`${num} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ])
    parts.push(bytes)
    length += bytes.length
  })
  const stmNum = bodies.length + 1
  const xrefNum = bodies.length + 2
  const memberIndex = new Map<number, number>()
  if (members.length > 0) {
    let header = ""
    let data = ""
    members.forEach((num, index) => {
      memberIndex.set(num, index)
      header += `${num} ${data.length} `
      const body = bodies[num - 1]!
      if (typeof body !== "string") throw new Error("an object stream member is a dictionary")
      data += `${body}\n`
    })
    const plain = Buffer.from(header + data, "latin1")
    const packed = deflateSync(plain)
    offsets.set(stmNum, length)
    const bytes = Buffer.concat([
      Buffer.from(
        `${stmNum} 0 obj\n<</Type/ObjStm/N ${members.length}/First ${header.length}/Length ${packed.length}/Filter/FlateDecode>>\nstream\n`,
        "latin1",
      ),
      packed,
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    ])
    parts.push(bytes)
    length += bytes.length
  }
  const size = xrefNum + 1
  const width = 4
  const rows: number[][] = []
  for (let num = 0; num < size; num++) {
    const index = memberIndex.get(num)
    const row =
      num === xrefNum
        ? [1, length]
        : index !== undefined
        ? [2, stmNum, index]
        : offsets.has(num)
        ? [1, offsets.get(num)!]
        : [0, 0]
    const [kind, f2 = 0, f3 = 0] = row
    rows.push([kind!, f2 >> 8, f2 & 0xff, f3])
  }
  let plain: Buffer
  if (predictor) {
    const out: number[] = []
    let previous = [0, 0, 0, 0]
    for (const row of rows) {
      out.push(2, ...row.map((b, i) => (b - previous[i]!) & 0xff))
      previous = row
    }
    plain = Buffer.from(out)
  } else {
    plain = Buffer.from(rows.flat())
  }
  const packed = deflateSync(plain)
  const parms = predictor ? `/DecodeParms<</Predictor 12/Columns ${width}>>` : ""
  const head =
    `${xrefNum} 0 obj\n<</Type/XRef/Size ${size}/W[1 2 1]/Root 1 0 R/Filter/FlateDecode` +
    `${parms}/Length ${packed.length}>>\nstream\n`
  parts.push(
    Buffer.concat([
      Buffer.from(head, "latin1"),
      packed,
      Buffer.from(`\nendstream\nendobj\nstartxref\n${length}\n%%EOF\n`, "latin1"),
    ]),
  )
  return new Uint8Array(Buffer.concat(parts))
}
