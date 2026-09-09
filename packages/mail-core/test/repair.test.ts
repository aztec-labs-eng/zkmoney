import { repairCandidates, wasRebuilt } from "../src/repair"

describe("a footer that was never base64", () => {
  const HTML = "<html><body><p>Total due: 760.80</p>"
  const FOOTER =
    '<br style="clear: both;"> <br style="clear: both;"> <div id="trustifiTDFooter">scanned</div>'

  it("strips it from a body the gateway appended to in the clear", () => {
    const names = repairCandidates(HTML + FOOTER).map((r) => r.name)
    expect(names).toContain("trustifi-footer-plain")
    const repaired = repairCandidates(HTML + FOOTER).find((r) => r.name === "trustifi-footer-plain")
    expect(repaired!.body).toBe(HTML)
  })

  // A body that never carried the footer must not be truncated to nothing.
  it("offers no plain strip when the marker is absent", () => {
    expect(repairCandidates(HTML).map((r) => r.name)).toEqual(["none"])
  })
})

describe("recognising a message an inbound gateway rebuilt", () => {
  // The boundary nodemailer generates. Trustifi re-serialises some mail rather than appending to
  // it, and then the signed octets are gone rather than recoverable.
  it("sees a nodemailer boundary", () => {
    expect(wasRebuilt("...\r\n----_NmP-6ff6c3747b36cf32-Part_1--\r\n")).toBe(true)
  })

  it("does not mistake an ordinary boundary for one", () => {
    expect(wasRebuilt("------=_Part_facturx_0042\r\nContent-Type: application/xml")).toBe(false)
    expect(wasRebuilt("--000000000000a1b2c3\r\n")).toBe(false)
  })
})
