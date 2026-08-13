// AWS Lambda entry for the push queue: the SQS event source mapping (iac/launch-campaign/
// lambda.tf) hands batches straight to this handler, so delivery is fully serverless: no
// polling, nothing long-running, scale-to-zero. Partial batch responses map the app's "retry"
// outcome onto SQS redelivery.
//
// Bundle with `pnpm build:push-lambda`. Function env (set out-of-band on the function, never in
// Terraform state): DATABASE_URL, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
import { createDb, type Db } from "./db"
import { loadDbEnv, loadPushEnv } from "./env"
import { createWebPushSender, processSqsRecords, type SqsRecordLike } from "./push-dispatch"
import type { PushSender } from "./push"

let dbPromise: Promise<Db> | undefined
let sender: PushSender | undefined

export async function handler(event: {
  Records: SqsRecordLike[]
}): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const db = await (dbPromise ??= createDb(loadDbEnv()))
  sender ??= createWebPushSender(loadPushEnv())
  return processSqsRecords(db, sender, event.Records)
}
