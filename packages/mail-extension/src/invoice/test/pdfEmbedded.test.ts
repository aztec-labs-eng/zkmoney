import { describe, expect, it } from "vitest"

import { readEmbeddedFiles } from "../pdfEmbedded"
import { binaryString, buildPdf, ciiXml, toBytes, utf8 } from "./fixtures"

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

describe("readEmbeddedFiles", () => {
  it("walks the EmbeddedFiles name tree to a Flate-compressed attachment", async () => {
    const pdf = await buildPdf({ attachments: [{ name: "factur-x.xml", content: ciiXml() }] })
    const { files, warnings } = await readEmbeddedFiles(pdf)
    expect(warnings).toEqual([])
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({
      name: "factur-x.xml",
      mediaType: "text/xml",
      relationship: "Alternative",
    })
    expect(text(files[0]!.bytes)).toBe(ciiXml())
  })

  it("reads an uncompressed attachment stream", async () => {
    const pdf = await buildPdf({
      attachments: [{ name: "ZUGFeRD-invoice.xml", content: "<a>plain</a>", compress: false }],
    })
    const { files } = await readEmbeddedFiles(pdf)
    expect(text(files[0]!.bytes)).toBe("<a>plain</a>")
  })

  it("finds attachments whose catalog and file specifications sit inside an object stream", async () => {
    const pdf = await buildPdf({
      attachments: [{ name: "factur-x.xml", content: ciiXml() }],
      objectStream: true,
    })
    const { files, warnings } = await readEmbeddedFiles(pdf)
    expect(warnings).toEqual([])
    expect(text(files[0]!.bytes)).toBe(ciiXml())
  })

  it("returns several attachments in name-tree order", async () => {
    const pdf = await buildPdf({
      attachments: [
        { name: "notes.txt", content: "hello", subtype: "text/plain" },
        { name: "factur-x.xml", content: ciiXml() },
      ],
    })
    const { files } = await readEmbeddedFiles(pdf)
    expect(files.map((file) => file.name)).toEqual(["notes.txt", "factur-x.xml"])
    expect(files[0]!.mediaType).toBe("text/plain")
  })

  it("falls back to the catalog /AF array when the name tree is absent", async () => {
    const pdf = await buildPdf({
      attachments: [{ name: "factur-x.xml", content: ciiXml() }],
      nameTree: false,
    })
    const { files, warnings } = await readEmbeddedFiles(pdf)
    expect(warnings).toEqual(["no EmbeddedFiles name tree; used the catalog /AF array"])
    expect(text(files[0]!.bytes)).toBe(ciiXml())
  })

  it("sweeps for loose file specifications when neither route exists", async () => {
    const pdf = await buildPdf({
      attachments: [{ name: "factur-x.xml", content: ciiXml() }],
      nameTree: false,
      associatedFiles: false,
    })
    const { files, warnings } = await readEmbeddedFiles(pdf)
    expect(warnings).toEqual(["no EmbeddedFiles name tree; swept for loose /Filespec objects"])
    expect(files[0]!.name).toBe("factur-x.xml")
  })

  it("reports a PDF it cannot read rather than throwing", async () => {
    const { files, warnings } = await readEmbeddedFiles(utf8("this is not a pdf at all"))
    expect(files).toEqual([])
    expect(warnings).toContain("missing %PDF header")
  })

  it("names the filter it does not implement", async () => {
    const pdf = await buildPdf({
      attachments: [{ name: "a.xml", content: "<a/>", compress: false }],
    })
    const patched = binaryString(pdf).replace(
      "/Type /EmbeddedFile",
      "/Type /EmbeddedFile /Filter /LZWDecode",
    )
    const { files, warnings } = await readEmbeddedFiles(toBytes(patched))
    expect(files).toEqual([])
    expect(warnings).toEqual(["a.xml: unsupported stream filter LZWDecode"])
  })
})
