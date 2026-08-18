// AWS Lambda entry for the push queue: the SQS event source mapping (iac/launch-campaign/
// lambda.tf) hands batches straight to this handler, so delivery is fully serverless: no
// polling, nothing long-running, scale-to-zero. Partial batch responses map the app's "retry"
// outcome onto SQS redelivery.
//
// Bundle with `pnpm build:push-lambda`. Config (DATABASE_URL, VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY, VAPID_SUBJECT) comes from the launch-campaign-push-<env> Secrets Manager
// secret, merged into process.env on cold start; Terraform sets only CAMPAIGN_SECRETS_ARN.
import createDebug from "debug"
import { loadSecretsIntoEnv } from "./aws/secrets"
import { createDb, type Db } from "./db"
import { loadDbEnv, loadPushEnv } from "./env"
import { createWebPushSender, processSqsRecords, type SqsRecordLike } from "./push-dispatch"
import type { PushSender } from "./push"

let bootPromise: Promise<void> | undefined
let dbPromise: Promise<Db> | undefined
let sender: PushSender | undefined

async function boot(): Promise<void> {
  const deployed = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME?.trim())
  const secretId = process.env.CAMPAIGN_SECRETS_ARN?.trim()
  if (secretId) await loadSecretsIntoEnv(secretId)
  else if (deployed) throw new Error("CAMPAIGN_SECRETS_ARN is not set on the function")
  // Without this guard a missing DATABASE_URL falls back to SQLite at a relative path, which on
  // Lambda's read-only filesystem surfaces as EROFS instead of the real problem.
  if (deployed && !process.env.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL missing from the push worker secret")
  }
  // debug computed its enabled set at module import, before the secret merge; re-apply.
  if (process.env.DEBUG) createDebug.enable(process.env.DEBUG)
}

export async function handler(event: {
  Records: SqsRecordLike[]
}): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  // Rejections clear their cache: a transient bootstrap failure in a warm environment must be
  // retried by the next batch, not replayed from the cached promise forever.
  await (bootPromise ??= boot().catch((error: unknown) => {
    bootPromise = undefined
    throw error
  }))
  const db = await (dbPromise ??= createDb(loadDbEnv()).catch((error: unknown) => {
    dbPromise = undefined
    throw error
  }))
  sender ??= createWebPushSender(loadPushEnv())
  return processSqsRecords(db, sender, event.Records)
}
