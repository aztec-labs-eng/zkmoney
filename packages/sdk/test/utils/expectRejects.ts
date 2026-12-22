import { expect } from "vitest"

export async function expectRejects(
  fn: () => Promise<{ txPromise: Promise<unknown> }>,
): Promise<void> {
  await expect(
    (async () => {
      const result = await fn()
      await result.txPromise
    })(),
  ).rejects.toThrow()
}
