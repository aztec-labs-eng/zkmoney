import { repairCandidates } from "../src/repair"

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
