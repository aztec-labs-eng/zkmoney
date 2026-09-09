import { describe, expect, it } from "vitest"

import { child, findFirst, nodeText, parseXml, path, pathText } from "../xml"
import { toBytes, utf8 } from "./fixtures"

describe("parseXml", () => {
  it("strips prefixes and resolves namespaces", () => {
    const root = parseXml('<a:root xmlns:a="urn:a"><a:kid>x</a:kid></a:root>')!
    expect(root.name).toBe("root")
    expect(root.namespace).toBe("urn:a")
    expect(child(root, "kid")!.namespace).toBe("urn:a")
  })

  it("inherits a default namespace and lets children override it", () => {
    const root = parseXml('<r xmlns="urn:d"><k xmlns="urn:o"><deep/></k></r>')!
    expect(root.namespace).toBe("urn:d")
    expect(path(root, "k", "deep")!.namespace).toBe("urn:o")
  })

  it("reads attributes, self-closing tags, CDATA and entities", () => {
    const root = parseXml(
      `<r><amount currencyID="EUR">1&#46;00</amount><empty/><note><![CDATA[a < b & c]]></note>` +
        `<esc>&lt;tag&gt; &amp; &quot;q&quot;</esc></r>`,
    )!
    expect(child(root, "amount")!.attrs.currencyID).toBe("EUR")
    expect(pathText(root, "amount")).toBe("1.00")
    expect(child(root, "empty")!.children).toEqual([])
    expect(pathText(root, "note")).toBe("a < b & c")
    expect(pathText(root, "esc")).toBe('<tag> & "q"')
  })

  it("skips declarations, comments, processing instructions and doctypes", () => {
    const root = parseXml(
      `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x "y">]><!-- <fake/> --><r><?php ?><k>v</k></r>`,
    )!
    expect(root.name).toBe("r")
    expect(pathText(root, "k")).toBe("v")
  })

  it("recovers from a mismatched end tag instead of losing the document", () => {
    const root = parseXml("<r><a><b>v</a></r>")!
    expect(pathText(root, "a", "b")).toBe("v")
  })

  it("returns null when there is no element at all", () => {
    expect(parseXml("   ")).toBeNull()
    expect(parseXml("not xml")).toBeNull()
  })

  it("honours the encoding declared in the prolog", () => {
    const latin1 = toBytes('<?xml version="1.0" encoding="ISO-8859-1"?><r>caf\xe9</r>')
    expect(nodeText(parseXml(latin1)!)).toBe("café")
    expect(nodeText(parseXml(utf8("<r>café</r>"))!)).toBe("café")
  })

  it("finds a node by local name at any depth", () => {
    const root = parseXml("<r><a><b><target>hit</target></b></a></r>")!
    expect(nodeText(findFirst(root, "target"))).toBe("hit")
    expect(findFirst(root, "absent")).toBeUndefined()
  })
})
