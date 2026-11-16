import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { reportEnv } from "../../errors/errorModal"
import { sendErrorReport } from "../../errors/shareErrorReport"

/**
 * What names a halted upgrade in a bug report: the halt, the phase it stopped in, and the state of
 * each transaction the run sent. Never a hash or the error's message, which can carry account details.
 */
export function haltId(record: MetadataMigrationRecord): string {
  const tx = (hash?: string, status?: string) => (hash ? status ?? "unknown" : "none")
  return [
    record.halt ?? "none",
    record.haltedIn ?? "unknown",
    `bootstrap:${tx(record.bootstrapTx, record.bootstrapStatus)}`,
    `subscription:${tx(record.subscriptionTx, record.subscriptionStatus)}`,
    `allowance:${record.allowance}`,
    `funds:${record.fundsSent ? "sent" : "none"}`,
  ].join("/")
}

/** Sends the halted run's id and the device to the bug reports; whether they took it. */
export const sendHaltReport = (record: MetadataMigrationRecord): Promise<boolean> =>
  sendErrorReport({
    title: "Upgrade halted",
    message: haltId(record),
    context: "migration",
    env: reportEnv(),
  })
