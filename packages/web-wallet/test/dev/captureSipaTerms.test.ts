import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { beforeEach, expect, it, vi } from "vitest"

const demo = { enabled: true }
const { captureDemo } = await import("../../scripts/ui-capture/fixtures/control")
const { readSipaPortalTerms } = await import("../../scripts/ui-capture/fixtures/sipa-terms")
const { captureSipaPortalTerms, ORIGIN_PORTAL } = await import(
  "../../scripts/ui-capture/fixtures/processing-origin"
)

const { DEMO_L1_TOKEN, DEMO_OXIDE_TUPLE } = await import("../../src/dev/demoFixtures")

/** The demo deployment's deposit row. */
const ROUTE = {
  forwardingTable: DEMO_OXIDE_TUPLE.forwardingTable as `0x${string}`,
  token: DEMO_L1_TOKEN,
  rowKey: SipaIntent.Deposit,
}
const panel = () => readSipaPortalTerms(undefined as never, ROUTE)

beforeEach(() => {
  sessionStorage.clear()
  demo.enabled = true
  vi.spyOn(captureDemo, "active").mockImplementation(() => demo.enabled)
})

it("gives the funding panel the processing observer's terms for every origin fixture", async () => {
  // Before any retry click, so the failing lookup still fails for both.
  history.replaceState(null, "", "/?flowFixture=success&originFixture=failing")
  await expect(panel()).rejects.toThrow("portal lookup failed")
  await expect(captureSipaPortalTerms()).rejects.toThrow("portal lookup failed")

  const retry = document.createElement("button")
  retry.dataset.testid = "funding-capacity-retry"
  document.body.append(retry)
  retry.click()
  expect((await panel()).portal).toBe(ORIGIN_PORTAL)
  expect(await panel()).toEqual(await captureSipaPortalTerms())

  for (const query of ["originFixture=other", ""]) {
    history.replaceState(null, "", `/?flowFixture=success&${query}`)
    expect(await panel()).toEqual(await captureSipaPortalTerms())
  }
  history.replaceState(null, "", "/?flowFixture=success")
  expect((await panel()).portal).not.toBe(ORIGIN_PORTAL)
})
