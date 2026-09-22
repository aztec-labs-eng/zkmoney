// Runs the 24h-before-expiry reminder sweep against the configured database — the local/manual
// form of the EventBridge schedule (iac/launch-campaign/reminders.tf). Needs MAILGUN_API_KEY and
// MAILGUN_DOMAIN in the env to actually send.

import { closeDb, createDb } from "../src/api/db"
import { resolveEmailSender } from "../src/api/email"
import { loadDbEnv, loadServerEnv } from "../src/api/env"
import { createPosthogEventSender } from "../src/api/posthog"
import { sendDueExpiryReminders } from "../src/api/reminders"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {}
}

const db = await createDb(loadDbEnv())
try {
  const summary = await sendDueExpiryReminders(db, {
    mailer: resolveEmailSender() ?? null,
    events: createPosthogEventSender(),
    siteUrl: loadServerEnv().baseURL,
  })
  console.log(`sent ${summary.sent}, failed ${summary.failed}`)
  if (summary.failed > 0) process.exitCode = 1
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await closeDb(db)
}
