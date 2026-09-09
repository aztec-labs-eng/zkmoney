import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"

describe("verification keys", () => {
  it("are the same on every run", async () => {
    const a = await createNodePort()
    const first = {
      leaf: (await a.vk("leaf")).hash,
      leafFinal: (await a.vk("leafFinal")).hash,
      node: (await a.vk("node")).hash,
    }
    await a.dispose()
    const b = await createNodePort()
    const second = {
      leaf: (await b.vk("leaf")).hash,
      leafFinal: (await b.vk("leafFinal")).hash,
      node: (await b.vk("node")).hash,
    }
    await b.dispose()
    console.log(JSON.stringify({ first, second }, null, 2))
    expect(second).toEqual(first)
  }, 600_000)
})
