/**
 * The end-to-end run.
 *
 *   pnpm tsx scripts/e2e.ts
 *
 * Brings up a throwaway Postgres, starts the service and the two things it talks to, and walks one
 * invoice from a signed message to a payout attestation. Exits non-zero on the first step that
 * fails, and always prints what was faked — a green run that hid a stub would be worse than a red
 * one.
 */

import { runE2E } from "./e2e/run.js"
import { throwawayPostgres } from "./e2e/postgres.js"

const rule = (label = ""): void =>
  console.log(label ? `\n${label}\n${"-".repeat(label.length)}` : "-".repeat(78))

async function main(): Promise<void> {
  console.log("=".repeat(78))
  console.log("invoice-scanner end-to-end: a signed invoice through to a payout attestation")
  console.log("=".repeat(78))

  const db = await throwawayPostgres({ log: (line) => console.log(`  ${line}`) })
  try {
    rule("Run")
    const report = await runE2E({ databaseUrl: db.url, log: (line) => console.log(line) })

    if (report.lanes) {
      rule("Lanes, as /health reports them")
      for (const [name, state] of Object.entries(report.lanes)) console.log(`  ${name}: ${state}`)
    }

    rule("Faked, by interface")
    if (report.faked.length === 0) console.log("  nothing")
    for (const name of report.faked) console.log(`  ${name}`)

    rule("What this run does not show")
    for (const warning of report.warnings) console.log(`  - ${warning}`)

    if (report.funding) {
      rule("Funding leg, on the sandbox")
      console.log(`  burn            ${report.funding.l2TxHash}`)
      console.log(`  withdrawal      ${report.funding.withdrawalId}`)
      console.log(`  L1 release      ${report.funding.l1TxHash ?? "(tx not resolved)"}`)
      console.log(`  address         ${report.funding.toAddress}`)
      console.log(
        `  holds           ${report.funding.balance} base units = ${report.funding.amount}`,
      )
      console.log(`  after           ${report.funding.seconds}s`)
    }

    if (report.ibanHash) {
      rule("iban_hash")
      console.log(`  invoice proof       ${report.ibanHash.fromProof}`)
      console.log(`  payout attestation  ${report.ibanHash.fromAttestation}`)
      console.log(`  equal               ${report.ibanHash.equal}`)
    }

    rule()
    const failed = report.steps.filter((s) => !s.ok)
    console.log(
      report.ok
        ? `PASS — ${report.steps.length} steps, ${report.faked.length} faked interface(s)`
        : `FAIL — step ${failed[0]?.n}: ${failed[0]?.error}`,
    )
    if (!report.ok) process.exitCode = 1
  } finally {
    await db.close()
  }
}

await main().catch((err) => {
  console.error("\nthe run could not start:", err instanceof Error ? err.stack : err)
  process.exitCode = 1
})
