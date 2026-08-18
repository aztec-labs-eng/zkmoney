// Cold-start bootstrap for the Lambda entry, cached across warm invocations: secrets from
// Secrets Manager into process.env, bb.js paths for the bundled layout, then the shared server
// context (auth, db pool, S3/OG service) wired with the KMS crypto adapter and self-invoking
// background tasks. Off Lambda (the deployed-routing tests drive lambda.ts directly), the AWS
// pieces are skipped and the local fallbacks apply.

import { join } from "node:path"
import createDebug from "debug"
import { createServerContext, type ServerContext } from "../auth"
import { createLocalCrypto } from "../crypto"
import { createLambdaBackgroundTasks } from "./background"
import { createKmsCrypto } from "./kms"
import { loadSecretsIntoEnv } from "./secrets"

let contextPromise: Promise<ServerContext> | undefined

export function getLambdaServerContext(): Promise<ServerContext> {
  // The .catch below drops a rejected promise from the cache: a transient failure (Secrets
  // Manager blip) must not condemn every later invocation of this warm environment.
  return (contextPromise ??= (async () => {
    const functionName = process.env.AWS_LAMBDA_FUNCTION_NAME?.trim()
    if (functionName) {
      // The build script ships the wasm beside index.js; CRS downloads need the one writable path.
      process.env.BB_WASM_PATH ??= join(process.cwd(), "barretenberg-threads.wasm.gz")
      process.env.CRS_PATH ??= "/tmp/bb-crs"
    }

    const secretId = process.env.CAMPAIGN_SECRETS_ARN?.trim()
    if (secretId) await loadSecretsIntoEnv(secretId)
    else if (functionName) throw new Error("CAMPAIGN_SECRETS_ARN is not set on the function")

    // debug computed its enabled set at module import, before the secret merge; re-apply so a
    // DEBUG key in the secret takes effect.
    if (process.env.DEBUG) createDebug.enable(process.env.DEBUG)

    const kmsKeyId = process.env.CAMPAIGN_KMS_KEY_ID?.trim()
    if (functionName && !kmsKeyId) throw new Error("CAMPAIGN_KMS_KEY_ID is not set on the function")

    return createServerContext({
      crypto: (env) => (kmsKeyId ? createKmsCrypto(kmsKeyId) : createLocalCrypto(env.authSecret)),
      background: functionName ? () => createLambdaBackgroundTasks(functionName) : undefined,
    })
  })().catch((error: unknown) => {
    contextPromise = undefined
    throw error
  }))
}
