import { describe, expect, it } from "vitest"
import { forkSky, wardSlot, type ForkProbe } from "../scripts/lib/sandboxFork.js"

const ALL: ForkProbe["deployed"] = { dai: true, usds: true, sUsds: true, daiUsds: true }

describe("forkSky", () => {
  it("leaves a plain anvil on the mocks, whatever sits at mainnet's addresses", () => {
    expect(forkSky({ forkBlock: undefined, deployed: ALL })).toBeUndefined()
  })

  it("takes mainnet's DAI and Sky on a fork that has them", () => {
    expect(forkSky({ forkBlock: 26335681, deployed: ALL })).toEqual({
      dai: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      usds: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
      sUsds: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD",
      daiUsds: "0x3225737a9Bbb6473CB4a45b7244ACa2BeFdB276A",
    })
  })

  it("refuses a fork without one of them, naming it and the block", () => {
    const probe = { forkBlock: 19000000, deployed: { ...ALL, sUsds: false, daiUsds: false } }
    expect(() => forkSky(probe)).toThrow(/19000000.*sUsds, daiUsds/)
  })
})

describe("wardSlot", () => {
  it("is the slot of wards[minter], as `cast index address <minter> 0` computes it", () => {
    expect(wardSlot("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266")).toBe(
      "0x723077b8a1b173adc35e5f0e7e3662fd1208212cb629f9c128551ea7168da722",
    )
  })
})
