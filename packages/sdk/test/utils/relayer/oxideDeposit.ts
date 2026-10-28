import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"
import type { SandboxDepositParams } from "../../../src/sandbox/depositRail.js"

/**
 * Store params for an L1 portal deposit: the recipient redeems them in a free utility sim and the
 * next spend claims the deposit lazily in-tx.
 */
export type OxideDepositParams = SandboxDepositParams

/**
 * Bridge `amount` of the sandbox fee token to `l2Address` over the oxide portal.
 *
 * On a shared stack the fixture coordinator funds the suite from its treasury and performs the
 * deposit, answering with the params directly. A suite that owns its own sandbox drives
 * sandbox-env's script instead, which prints the same params on stdout.
 */
export async function fundOxideDeposit(
  l2Address: string,
  amount: bigint,
): Promise<OxideDepositParams> {
  if (sharedStack())
    return fixtureRequest<OxideDepositParams>("deposit", {
      to: l2Address,
      amount: amount.toString(),
    })

  const { stdout } = await promisify(execFile)(
    "pnpm",
    ["exec", "tsx", "scripts/fundSandboxOxideDeposit.ts", l2Address, amount.toString()],
    {
      cwd: fileURLToPath(new URL("../../../../tooling/sandbox-env/", import.meta.url)),
      timeout: 240_000,
      maxBuffer: 16 * 1024 * 1024,
    },
  )
  const match = stdout.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!match) throw new Error(`Funding returned no deposit parameters: ${stdout.slice(-2000)}`)
  return JSON.parse(match[1]!) as OxideDepositParams
}
