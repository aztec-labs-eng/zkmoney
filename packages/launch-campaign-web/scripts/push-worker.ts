// `pnpm push:worker` — drains the SQS push queue and exits: receives batches until one comes
// back empty, delivering each message's recorded notification via web-push. This is the dev-side
// counterpart of the serverless consumer (the Lambda behind the SQS event source mapping,
// iac/launch-campaign/lambda.tf) for when dev opts into the SQS path; staging/production deliver
// through the Lambda, so nothing polls and nothing runs long anywhere.
import { closeDb, createDb } from "../src/api/db"
import { loadDbEnv, loadPushEnv } from "../src/api/env"
import { processQueueOnce } from "../src/api/push-dispatch"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}

const pushEnv = loadPushEnv()
if (!pushEnv.sqsQueueUrl) {
  console.error("PUSH_SQS_QUEUE_URL is required to drain the queue")
  process.exit(1)
}

const db = await createDb(loadDbEnv())
try {
  console.log(`draining ${pushEnv.sqsQueueUrl}`)
  let total = 0
  for (;;) {
    // Short receive wait: this is a drain, not a listener.
    const processed = await processQueueOnce(db, pushEnv, {}, 2)
    if (processed === 0) break
    total += processed
  }
  console.log(`drained ${total} messages`)
} finally {
  await closeDb(db)
}
