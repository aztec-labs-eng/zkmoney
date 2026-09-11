/**
 * Fund the sandbox depositor with oxide tokens.
 *
 *   pnpm sandbox:fund [--amount 1000]          (human units of the sandbox token)
 *
 * Runs the backend's own funding rail (`pnpm sandbox:fund-oxide`: L1 mint, portal deposit, blocks
 * driven until the message ripens) for the depositor's address and parks the STORE PARAMS it
 * prints under the depositor's data directory. The service stores them into its PXE at the next
 * boot, and the first escrow claims the deposit inside its own tx — so restart the service after.
 */

import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import dotenv from "dotenv"

import type { ParkedDeposit } from "../src/chain/sandboxDepositor.js"
import { applySandboxEnv } from "./sandbox/env.js"

applySandboxEnv()
dotenv.config({ path: [".env.local", ".env", "../.env.local", "../.env"] })

const BACKEND_DIR = fileURLToPath(new URL("../../", import.meta.url))

const { values } = parseArgs({ options: { amount: { type: "string", default: "1000" } } })

/** Whole base units of a human amount, exact: more places than the token holds is an error. */
function toBaseUnits(human: string, decimals: number): bigint {
  const [whole, fraction = ""] = human.split(".")
  if (!/^\d+$/.test(whole ?? "") || !/^\d*$/.test(fraction) || fraction.length > decimals) {
    throw new Error(`--amount ${human} is not a ${decimals}-decimal amount`)
  }
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0")
}

function fundOxide(recipient: string, amountWei: bigint): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["sandbox:fund-oxide", recipient, amountWei.toString()], {
      cwd: BACKEND_DIR,
      env: process.env,
      stdio: ["ignore", "pipe", "inherit"],
    })
    let out = ""
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString()
      out += text
      process.stdout.write(text)
    })
    child.on("error", reject)
    child.on("exit", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`sandbox:fund-oxide exited ${code}`)),
    )
  })
}

async function main(): Promise<void> {
  const { loadConfig } = await import("../src/config.js")
  const { createSandboxDepositor, readParkedDeposits, writeParkedDeposits } = await import(
    "../src/chain/sandboxDepositor.js"
  )

  const config = loadConfig()
  if (!config.sandboxDepositor) throw new Error("INVOICE_SCANNER_SANDBOX_DEPOSITOR is not on")
  const dataDirectory = config.sandboxDepositor.dataDirectory

  // A throwaway PXE: the address is a pure function of the key, and the service's own store may
  // be open in another process.
  const scratch = mkdtempSync(join(tmpdir(), "invoice-scanner-fund-"))
  let recipient: string
  let decimals: number
  const depositor = await createSandboxDepositor(
    { ...config.sandboxDepositor, dataDirectory: scratch },
    config.walletOrigin,
  )
  try {
    recipient = depositor.payer
    decimals = depositor.token.decimals
    console.log(`depositor ${recipient}`)
    console.log(`  spendable now: ${await depositor.balance()} (${depositor.token.symbol})`)
  } finally {
    await depositor.stop()
    rmSync(scratch, { recursive: true, force: true })
  }

  const amountWei = toBaseUnits(values.amount!, decimals)
  const out = await fundOxide(recipient, amountWei)
  const line = out.split("\n").find((l) => l.startsWith("DEPOSIT_PARAMS: "))
  if (!line) throw new Error("sandbox:fund-oxide printed no DEPOSIT_PARAMS line")
  const params = JSON.parse(line.slice("DEPOSIT_PARAMS: ".length)) as ParkedDeposit

  const parked = readParkedDeposits(dataDirectory)
  parked.push(params)
  writeParkedDeposits(dataDirectory, parked)
  console.log(
    `parked funding deposit ${params.leafIndex} (${values.amount} ${depositor.token.symbol}) ` +
      `under ${dataDirectory}: ${parked.length} pending. Restart the service to store it.`,
  )
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
