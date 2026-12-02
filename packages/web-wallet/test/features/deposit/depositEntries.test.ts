/**
 * Every way into the deposit goes through `useOpenDeposit`, which asks `selectDepositRoute` where
 * it leads: no screen navigates to the deposit page on its own, where an owed registration would
 * land on a page that never shows one.
 */
import { readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"

const SRC = join(__dirname, "../../../src")
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  )

describe("the ways into the deposit", () => {
  it("never navigate to the deposit page without the deposit route's Selector", () => {
    const direct = files(SRC)
      .filter((f) => /navigate\(\s*["'`]\/deposit["'`]/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f))
    expect(direct).toEqual([])
  })

  it.each([
    "ui/shell/AppShell/AppShell.tsx",
    "ui/home/HomeScreen/HomeScreen.tsx",
    "ui/receive/ReceiveScreen/ReceiveScreen.tsx",
    "ui/activity/ContactDetailScreen/ContactDetailScreen.tsx",
    "ui/deposit/BridgeInDetailModal/BridgeInDetailModal.tsx",
    "ui/deposit/ChooseNameSheet/ChooseNameSheet.tsx",
  ])("%s opens the deposit through useOpenDeposit", (file) => {
    expect(readFileSync(join(SRC, file), "utf8")).toContain("useOpenDeposit()")
  })
})
