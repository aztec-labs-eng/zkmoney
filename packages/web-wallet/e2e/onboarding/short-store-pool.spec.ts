import type { Page } from "@playwright/test"
import { expect, test } from "../support/test"
import { signInPrompt, wipeBrowserData } from "../support/browser"

/** The PXE store's pool directories and how many files each holds. */
const pxePools = (page: Page) =>
  page.evaluate(async () => {
    const root =
      (await navigator.storage.getDirectory()) as unknown as FileSystemDirectoryHandle & {
        keys(): AsyncIterable<string>
      }
    const pools: Record<string, number> = {}
    for await (const name of root.keys()) {
      if (!name.startsWith(".aztec-kv-pxe-")) continue
      const pool = await root.getDirectoryHandle(name)
      const files = (await pool.getDirectoryHandle(".opaque", {
        create: true,
      })) as unknown as { keys(): AsyncIterable<string> }
      pools[name] = 0
      for await (const _ of files.keys()) pools[name]++
    }
    return pools
  })

/** A navigation during a store's first open can leave one file in its pool (ZKM-1900). */
test("a store whose first open was cut short opens on the next load", async ({ context, page }) => {
  await page.goto("/enter")
  await expect
    .poll(async () => Object.values(await pxePools(page)), { timeout: 120_000 })
    .toEqual([8])
  const [pool] = Object.keys(await pxePools(page))

  await wipeBrowserData(context, page)
  await page.evaluate(async (directory) => {
    const root = await navigator.storage.getDirectory()
    const store = await root.getDirectoryHandle(directory, { create: true })
    const files = await store.getDirectoryHandle(".opaque", { create: true })
    await files.getFileHandle("cut-short", { create: true })
  }, pool)

  await page.goto("/enter")
  await expect.poll(() => pxePools(page), { timeout: 120_000 }).toEqual({ [pool]: 8 })
  await expect(signInPrompt(page).first()).toBeVisible({ timeout: 120_000 })
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
})
