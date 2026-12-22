import { describe, expect, it, vi } from "vitest"
import { paylinkPh } from "@obsidion/front-core/headless"
import { encodePaylinkInline, Fr } from "@obsidion/sdk"
import { emitLinkOpened } from "../../../src/flows/paylink/sponsoredPaylink"

const ROLLUP_ADDRESS = "0x" + "ab".repeat(20)
const SECRET = new Fr(7n)
const FRAGMENT = encodePaylinkInline({
  secret: SECRET,
  paylinkType: "paylinkDirect",
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
})
const PH = await paylinkPh({ rollupAddress: ROLLUP_ADDRESS, secret: SECRET })

describe("emitLinkOpened", () => {
  it("emits one link_opened carrying only stage/flavor/hash — never the fragment or secret", async () => {
    const paylinkEvent = vi.fn()
    emitLinkOpened({ paylinkEvent }, ROLLUP_ADDRESS, FRAGMENT)
    await vi.waitFor(() => expect(paylinkEvent).toHaveBeenCalledTimes(1))
    expect(paylinkEvent).toHaveBeenCalledWith({
      stage: "link_opened",
      flavor: "direct",
      amount_bucket: "unknown",
      paylink_ph: PH,
    })
    const wire = JSON.stringify(paylinkEvent.mock.calls)
    expect(wire).not.toContain(FRAGMENT)
    expect(wire).not.toContain(SECRET.toString())
  })
})
