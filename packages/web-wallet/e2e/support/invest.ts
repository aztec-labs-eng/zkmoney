/** The sandbox's WETH bridge, for the Invest QA flows: its manifest entry and L1 sends to it. */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { L1_RPC } from "./l1"

const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
/** Anvil's first dev account. */
const FUNDER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

export function cast(args: string[]): string {
  return execFileSync("cast", [...args, "--rpc-url", L1_RPC], { encoding: "utf8" }).trim()
}

/** The sandbox's WETH, the token of the pinned deployment's `weth` bridge, and its fee jar. */
export async function wethBridge(): Promise<{ token: string; feeJar: string }> {
  const manifest = (await (await fetch(MANIFEST_URL)).json()) as {
    deployments: {
      fees?: { jar?: string }
      bridges: { key?: string; bridgeId?: string; token: string }[]
    }[]
  }
  const deployment = manifest.deployments.at(-1)!
  const bridge = deployment.bridges.find((b) =>
    `${b.key ?? ""}${b.bridgeId ?? ""}`.includes("weth"),
  )
  if (!bridge) throw new Error("the sandbox manifest lists no WETH bridge")
  if (!deployment.fees?.jar) throw new Error("the sandbox manifest names no fee jar")
  return { token: bridge.token, feeJar: deployment.fees.jar }
}

/** Wraps `amount` wei of the funder's ether and sends the WETH to `to`. */
export function sendWeth(weth: string, to: string, amount: bigint): void {
  cast(["send", weth, "deposit()", "--value", amount.toString(), "--private-key", FUNDER_KEY])
  cast([
    "send",
    weth,
    "transfer(address,uint256)",
    to,
    amount.toString(),
    "--private-key",
    FUNDER_KEY,
  ])
}

/** `holder`'s balance of `token`, or of ether without one, in base units. */
export function l1Balance(holder: string, token?: string): bigint {
  const read = token
    ? cast(["call", token, "balanceOf(address)(uint256)", holder])
    : cast(["balance", holder])
  return BigInt(read.split(" ")[0]!)
}

/** Opens Ether's page from Investments, whose sidebar entry wears a "New" mark until its first visit. */
export async function openEther(page: Page): Promise<Locator> {
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Investments/ })
    .click()
  await page.getByTestId("invest-asset-eth").click({ timeout: 60_000 })
  return page.getByTestId("invest-asset")
}

/** The Activity export's rows, each by its column names. It clicks Export CSV on Activity. */
export async function exportedActivity(page: Page): Promise<Record<string, string>[]> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export CSV" }).click(),
  ])
  const [header, ...rows] = readFileSync((await download.path())!, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) =>
      [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map(([, field]) =>
        field!.startsWith('"') ? field!.slice(1, -1).replaceAll('""', '"') : field!,
      ),
    )
  return rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i] ?? ""])))
}
