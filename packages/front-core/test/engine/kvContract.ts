// The cases every `KvStore` passes: the in-memory fake here, walletStorage in web-wallet and the
// bot's file store in xmtp-bot. Only `vitest` and types are imported, so other packages run it.
import { describe, expect, it } from "vitest"
import type { KvStore } from "../../src/engine/kv"

export function kvContract(
  name: string,
  open: () => KvStore | Promise<KvStore>,
  /** A fresh store over what the last one saved, once its writes settle. */
  reopen?: () => KvStore | Promise<KvStore>,
): void {
  describe(`KvStore contract: ${name}`, () => {
    it("reads its own writes at once", async () => {
      const kv = await open()
      kv.setItem("a", "1")
      expect(kv.getItem("a")).toBe("1")
      kv.removeItem("a")
      expect(kv.getItem("a")).toBeNull()
    })

    it("lists the keys it holds", async () => {
      const kv = await open()
      await kv.commitTransaction([
        ["x/1", "1"],
        ["x/2", "2"],
      ])
      kv.removeItem("x/1")
      expect(kv.keys().filter((key) => key.startsWith("x/"))).toEqual(["x/2"])
    })

    it("applies a transaction's writes and removals together", async () => {
      const kv = await open()
      kv.setItem("gone", "1")
      await kv.commitTransaction([
        ["kept", "2"],
        ["gone", null],
      ])
      expect(kv.getItem("kept")).toBe("2")
      expect(kv.getItem("gone")).toBeNull()
    })

    it("sees a batch's writes inside and after it", async () => {
      const kv = await open()
      let inside: string | null = null
      const saved = kv.batch(() => {
        kv.setItem("b", "1")
        inside = kv.getItem("b")
      })
      expect(inside).toBe("1")
      await saved
      expect(kv.getItem("b")).toBe("1")
    })

    it("keeps nothing a throwing batch wrote", async () => {
      const kv = await open()
      expect(() =>
        kv.batch(() => {
          kv.setItem("c", "1")
          throw new Error("boom")
        }),
      ).toThrow("boom")
      expect(kv.getItem("c")).toBeNull()
    })

    it("tells listeners each saved write, a batch's in one call, and nothing of a throwing batch", async () => {
      const kv = await open()
      const heard: (readonly (readonly [string, string | null])[])[] = []
      const off = kv.onCommit((ops) => heard.push(ops.filter(([key]) => key.startsWith("n/"))))
      kv.setItem("n/a", "1")
      await kv.commitTransaction([
        ["n/b", "2"],
        ["n/a", null],
      ])
      await kv.batch(() => {
        kv.setItem("n/c", "3")
        kv.setItem("n/d", "4")
      })
      expect(() =>
        kv.batch(() => {
          kv.setItem("n/e", "5")
          throw new Error("boom")
        }),
      ).toThrow("boom")
      off()
      kv.setItem("n/f", "6")
      await kv.commitTransaction([])
      expect(heard.filter((ops) => ops.length > 0)).toEqual([
        [["n/a", "1"]],
        [
          ["n/b", "2"],
          ["n/a", null],
        ],
        [
          ["n/c", "3"],
          ["n/d", "4"],
        ],
      ])
    })

    if (reopen) {
      it("keeps saved writes across a reopen", async () => {
        const kv = await open()
        kv.setItem("p", "1")
        await kv.commitTransaction([["q", "2"]])
        const again = await reopen()
        expect(again.getItem("p")).toBe("1")
        expect(again.getItem("q")).toBe("2")
      })
    }
  })
}
