/**
 * The keys the tree carries, and the set the root admits.
 *
 * A node cannot hold its own key hash, so the admissible set rides up the tree as public input and
 * the root — the one circuit outside the set — pins it against compiled-in constants. That pin is
 * only as good as the constants, and nothing in the circuits can check them: the root's own
 * bytecode is what they live in. So they are mirrored in `constants.ts` and compared here against
 * what bb derives from the compiled leaf, final leaf and node.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { ROOT_ADMITS } from "../../src/prove/tree/constants"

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

  it("are the three the root admits", async () => {
    // A recompiled leaf and an unrecompiled root make a tree that folds cleanly and then fails at
    // `assert_root_shape` after every proof in it has been made. This is the same failure, at the
    // door.
    const port = await createNodePort()
    try {
      expect({
        leaf: (await port.vk("leaf")).hash,
        leafFinal: (await port.vk("leafFinal")).hash,
        node: (await port.vk("node")).hash,
      }).toEqual({ ...ROOT_ADMITS })
    } finally {
      await port.dispose()
    }
  }, 600_000)
})
