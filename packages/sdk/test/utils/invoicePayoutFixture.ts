/** Node-only JSON boundary to the extension's synthetic payout proof generator. */
import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { PayoutProofArgs } from "../../src/services/paylink/invoiceEscrow.js"

export interface LocalPayoutFixture {
  artifactHash: string
  intentId: string
  depositAddress: string
  expected: { minor: bigint; currency: string; iban: string }
  proof: PayoutProofArgs & {
    vk: PayoutProofArgs["vk"] & { hash: string }
    bridgeKeyHash: bigint
    ibanHash: bigint
    destinationMinor: bigint
    destinationCurrency: string
    sourceAmount: bigint
    sourceCurrency: string
    sourceRail: string
  }
}

export const LOCAL_PAYOUT_SOURCE = 1_000_000_000_000_000_000n
const SDK = fileURLToPath(new URL("../../", import.meta.url))
const GENERATOR = fileURLToPath(new URL("../../../mail-extension/test/e2e/localPayout.ts", import.meta.url))

export async function localPayoutFixture(args: { directory: string; name: string }): Promise<LocalPayoutFixture> {
  if (!/^pdf-[12]$/.test(args.name)) throw new Error("Local payout fixture must be pdf-1 or pdf-2")
  const output = join(args.directory, `local-payout-${args.name}.json`)
  await new Promise<void>((resolve, reject) => {
    const child = spawn("pnpm", ["exec", "tsx", GENERATOR, args.directory, args.name, output], {
      cwd: SDK, stdio: "inherit",
    })
    child.once("error", reject)
    child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`Synthetic payout generator failed: ${signal ?? code}`)))
  })
  const result = JSON.parse(await readFile(output, "utf8")) as LocalPayoutFixture
  result.expected.minor = BigInt(result.expected.minor)
  for (const name of ["bridgeKeyHash", "ibanHash", "destinationMinor", "sourceAmount"] as const)
    result.proof[name] = BigInt(result.proof[name])
  return result
}
