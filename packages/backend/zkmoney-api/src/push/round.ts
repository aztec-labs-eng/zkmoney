/** One push round: claims the round, pushes every registered device, then drops dead tokens. */
import type { Pool } from "pg"
import type { createApnsClient, Device, Environment } from "./apns.js"

export async function runRound(
  pool: Pool,
  apns: ReturnType<typeof createApnsClient>,
  everyMinutes: number,
): Promise<void> {
  // Half the interval: schedule jitter never skips a round, but a retry inside the interval sends
  // nothing.
  const claimed = await pool.query(
    `UPDATE push_rounds SET started_at = now()
     WHERE id = 1 AND started_at < now() - make_interval(secs => $1 * 30)`,
    [everyMinutes],
  )
  if (claimed.rowCount === 0) return console.log("push round: claimed by an earlier run")

  const { rows } = await pool.query<Device & { revision: string }>(
    "SELECT token, revision, environment FROM push_devices",
  )
  const outcomes = await apns.send(rows)
  const count = { sent: 0, unregistered: 0, bad: 0, stop: 0, failed: 0, unanswered: 0, skipped: 0 }
  for (const outcome of outcomes.values()) count[outcome]++

  // A wrong topic or key stops the round and must never empty the table. A majority of
  // BadDeviceToken means the wrong environment or key, not dead tokens. 410 comes only for a token
  // valid for this topic and environment, so no config error can cause it.
  const stopped = count.stop > 0
  // Per environment: a wrong sandbox setup must not hide behind healthy production answers.
  const tally = { sandbox: { bad: 0, answered: 0 }, production: { bad: 0, answered: 0 } }
  for (const row of rows) {
    const outcome = outcomes.get(row.token)
    if (outcome === "bad") tally[row.environment].bad++
    if (outcome && ["sent", "unregistered", "bad", "failed"].includes(outcome)) {
      tally[row.environment].answered++
    }
  }
  const trustBad = (environment: Environment) =>
    tally[environment].bad * 2 <= tally[environment].answered
  for (const environment of ["sandbox", "production"] as const) {
    if (!trustBad(environment)) {
      console.error(
        `push round: most ${environment} answers were BadDeviceToken; keeping those rows`,
      )
    }
  }
  const dead = stopped
    ? []
    : rows.filter((row) => {
        const outcome = outcomes.get(row.token)
        return outcome === "unregistered" || (outcome === "bad" && trustBad(row.environment))
      })
  // The pushed revision: a device that registered again during the round keeps its row.
  const { rowCount: deleted } = await pool.query(
    `DELETE FROM push_devices d
     USING unnest($1::text[], $2::bigint[]) AS g(token, revision)
     WHERE d.token = g.token AND d.revision = g.revision`,
    [dead.map((row) => row.token), dead.map((row) => row.revision)],
  )
  console.log(
    `push round: sent=${count.sent} deleted=${deleted} skipped=${count.skipped} ` +
      `failed=${count.failed + count.bad + count.unregistered} unanswered=${count.unanswered} ` +
      `stopped=${stopped}`,
  )
}
