// `pnpm push:worker [-- --once]` — the SQS consumer: long-polls the push queue and delivers each
// message's recorded notification via web-push. Settled messages (sent, permanently failed,
// already-sent duplicates) are deleted; transient failures keep their message so the visibility
// timeout redelivers it and the DLQ redrive caps the attempts. --once runs a single receive
// batch and exits (cron-friendly); the default is a long-running loop.
import { parseArgs } from "node:util"
import { closeDb, createDb } from "../server/db"
import { loadDbEnv, loadPushEnv } from "../server/env"
import { processQueueOnce } from "../server/push-dispatch"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}

const argv = process.argv.slice(2)
if (argv[0] === "--") argv.shift()
const { values } = parseArgs({ args: argv, options: { once: { type: "boolean", default: false } } })

const pushEnv = loadPushEnv()
if (!pushEnv.sqsQueueUrl) {
  console.error("PUSH_SQS_QUEUE_URL is required to run the worker")
  process.exit(1)
}

const db = await createDb(loadDbEnv())
try {
  console.log(`polling ${pushEnv.sqsQueueUrl}${values.once ? " (single batch)" : ""}`)
  do {
    const processed = await processQueueOnce(db, pushEnv)
    if (processed > 0) console.log(`processed ${processed} messages`)
  } while (!values.once)
} finally {
  await closeDb(db)
}
