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

/** A page whose `/Annots` is a reference to an array object holding two bare link annotations. */
export const ANNOTS_REF_BODIES = [
  "<</Type/Catalog/Pages 2 0 R>>",
  "<</Type/Pages/Kids[3 0 R]/Count 1>>",
  "<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Annots 6 0 R/Contents 5 0 R>>",
  "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  contentStream("BT /F1 12 Tf (Total GBP 120.00) Tj ET"),
  "[7 0 R 8 0 R]",
  "<</Type/Annot/Subtype/Link/Rect[0 0 1 1]>>",
  "<</Type/Annot/Subtype/Link/Rect[1 1 2 2]>>",
] as const

/** A form XObject stream: `content` under `resources`, inline. */
export const formStream = (content: string, resources: string): Uint8Array =>
  contentStream(
    content,
    `/Type/XObject/Subtype/Form/BBox[0 0 300 72]/Matrix[1 0 0 1 0 0]/Resources<<${resources}>>`,
  )

export const IMAGE_BODY =
  "<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8>>"

/**
 * One page drawing form 5 beside its text; the form is `formStream(content, resources)` and object
 * 6 an image. `more` objects follow, numbered from 8.
 */
export function formBodies(
  content: string,
  resources = "/XObject<</Im1 6 0 R>>",
  more: readonly (string | Uint8Array)[] = [],
): (string | Uint8Array)[] {
  return [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>/XObject<</Fx 5 0 R>>>>/Contents 7 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    formStream(content, resources),
    IMAGE_BODY,
    contentStream("BT /F1 12 Tf (Total GBP 120.00) Tj ET q 300 0 0 72 0 0 cm /Fx Do Q"),
    ...more,
  ]
}

/** A form wrapping one image, the shape a logo takes. */
export const TEXT_FREE_FORM_BODIES = formBodies("q 300 0 0 72 0 0 cm /Im1 Do Q")

/** Form 5 draws form 8, which draws image 6. */
export const NESTED_FORM_BODIES = formBodies("q /Fy Do Q", "/XObject<</Fy 8 0 R>>", [
  formStream("q 300 0 0 72 0 0 cm /Im1 Do Q", "/XObject<</Im1 6 0 R>>"),
])

/** A form that shows text of its own. */
export const TEXT_FORM_BODIES = formBodies("BT /F1 9 Tf (x) Tj ET", "/Font<</F1 4 0 R>>")

/** Bytes no Flate block shortens, so the stream outruns the inflate bound. */
export function incompressible(length: number): string {
  let x = 0x2545f491
  let out = ""
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    out += String.fromCharCode((x >>> 16) & 0xff)
  }
  return out
}

/** One page whose `/Font` map names `count` Type1 fonts; the content draws through the first. */
export function manyFontsBodies(count: number): (string | Uint8Array)[] {
  const map = Array.from({ length: count }, (_, i) => `/F${i + 1} ${4 + i} 0 R`).join("")
  return [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    `<</Type/Page/Parent 2 0 R/Resources<</Font<<${map}>>>>/Contents ${4 + count} 0 R>>`,
    ...Array.from(
      { length: count },
      () => "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    ),
    contentStream("BT /F1 12 Tf (Total GBP 120.00) Tj ET"),
  ]
}

/** A two-byte `/ToUnicode` CMap that declares its lowest code last. */
export const OUT_OF_ORDER_CMAP = [
  "1 begincodespacerange",
  "<0000> <FFFF>",
  "endcodespacerange",
  "1 beginbfrange",
  "<0010> <0012> <0041>",
  "endbfrange",
  "1 beginbfchar",
  "<0003> <0020>",
  "endbfchar",
  "",
].join("\n")

/** One page drawn through a Type0 font under `OUT_OF_ORDER_CMAP`. */
export const TYPE0_BODIES = [
  "<</Type/Catalog/Pages 2 0 R>>",
  "<</Type/Pages/Kids[3 0 R]/Count 1>>",
  "<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
  "<</Type/Font/Subtype/Type0/BaseFont/Synthetic/Encoding/Identity-H/DescendantFonts[6 0 R]/ToUnicode 7 0 R>>",
  contentStream("BT /F1 12 Tf <001000110012000300100011> Tj ET"),
  "<</Type/Font/Subtype/CIDFontType2/BaseFont/Synthetic/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>>>",
  contentStream(OUT_OF_ORDER_CMAP),
] as const
