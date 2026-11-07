/** A second send waits for the first to release the anchor pin, instead of failing at once. */
import { describe, expect, it } from "vitest"

import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { serialTurns } from "../../src/obsidion/sendTurns.js"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe("serialTurns", () => {
  it("runs turns in call order, and a failed turn lets the next one run", async () => {
    const turns = serialTurns()
    const first = deferred()
    const order: string[] = []
    const a = turns.turn(async () => {
      order.push("a")
      await first.promise
      throw new Error("a failed")
    })
    const b = turns.turn(async () => void order.push("b"))
    await flush()
    expect(order).toEqual(["a"])
    first.resolve()
    await expect(a).rejects.toThrow()
    await b
    expect(order).toEqual(["a", "b"])
  })
})

describe("ObsidionWallet send turns", () => {
  it("starts a second send's entry sync only once the first send ended", async () => {
    const syncs: ReturnType<typeof deferred>[] = []
    const pxe = {
      sync: () => {
        const sync = deferred()
        syncs.push(sync)
        return sync.promise
      },
    }
    // The stub node answers nothing, so each send fails right after its entry sync.
    const wallet = new ObsidionWallet(pxe as never, {} as never, "0xrollup")
    const first = wallet.sendTx({} as never, {} as never)
    const second = wallet.sendTx({} as never, {} as never)
    const firstEnded = expect(first).rejects.toBeDefined()
    const secondEnded = expect(second).rejects.toBeDefined()
    await flush()
    expect(syncs).toHaveLength(1)

    syncs[0]!.resolve()
    await firstEnded
    await flush()
    expect(syncs).toHaveLength(2)
    syncs[1]!.resolve()
    await secondEnded
  })
})
