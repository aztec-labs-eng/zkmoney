import { resolve } from "node:path"
import { accessSync } from "node:fs"
import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { Sessions } from "./src/auth/session.js"
import { GoogleLogin, googleConfiguration } from "./src/auth/google.js"
import { DynamoTransactionStore } from "./src/auth/transactions.js"
import { EnvironmentRegistry, parseRegistry } from "./src/registry.js"
import { loadConsoleSecrets, sessionKeys, SsmDatabaseSecrets } from "./src/secrets.js"
import { createConsoleApp } from "./src/server.js"

async function main() {
  const secrets = await loadConsoleSecrets()
  if (Object.values(secrets).some((value) => !value || value === "REPLACE"))
    throw new Error("Missing console configuration")
  const origin = process.env.CLOUD_CONSOLE_ORIGIN!
  const table = process.env.CLOUD_CONSOLE_TRANSACTION_TABLE
  if (!table) throw new Error("Missing console transaction table")
  const cursorKey = Buffer.from(secrets.CURSOR_KEY, "base64url")
  if (cursorKey.length < 32) throw new Error("Invalid console cursor key")
  const log = (event: object) => console.log(JSON.stringify(event))
  const provider = new SsmDatabaseSecrets()
  const registry = new EnvironmentRegistry(
    parseRegistry(secrets.ENVIRONMENTS),
    provider,
    cursorKey,
    log,
  )
  const dynamo = new DynamoDBClient({
    region: process.env.AWS_REGION,
    requestHandler: { connectionTimeout: 1000, requestTimeout: 3000 },
    maxAttempts: 2,
  })
  const staticDir = resolve(process.env.CLOUD_CONSOLE_STATIC_DIR ?? "../../cloud-console/dist")
  accessSync(resolve(staticDir, "index.html"))
  const app = createConsoleApp({
    origin,
    sessions: new Sessions(origin, sessionKeys(secrets.SESSION_KEYS)),
    login: new GoogleLogin(
      googleConfiguration(secrets.GOOGLE_CLIENT_ID, secrets.GOOGLE_CLIENT_SECRET),
      origin,
    ),
    transactions: new DynamoTransactionStore(dynamo, table),
    registry,
    audit: log,
    staticDir,
  })
  const server = app.listen(Number(process.env.PORT ?? 5080), "0.0.0.0", () =>
    log({ event: "started" }),
  )
  const shutdown = () => {
    server.close(() => {
      void registry.close().finally(() => {
        provider.close()
        dynamo.destroy()
      })
    })
    setTimeout(() => process.exit(1), 15_000).unref()
  }
  process.once("SIGTERM", shutdown)
  process.once("SIGINT", shutdown)
}
main().catch((error: unknown) => {
  const failure = error instanceof Error ? error : undefined
  const name =
    [
      "Error",
      "TypeError",
      "SyntaxError",
      "RangeError",
      "CredentialsProviderError",
      "AccessDeniedException",
      "InvalidKeyId",
      "ParameterNotFound",
      "ThrottlingException",
      "TimeoutError",
    ].find((name) => name === failure?.name) ?? "UnknownError"
  const code =
    [
      "ENOENT",
      "EACCES",
      "ERR_INVALID_URL",
      "ERR_INVALID_ARG_TYPE",
      "ECONNREFUSED",
      "ETIMEDOUT",
      "ENOTFOUND",
      "EAI_AGAIN",
    ].find((code) => code === (failure as NodeJS.ErrnoException | undefined)?.code) ?? null
  const reason =
    [
      "Invalid console secret source",
      "Missing console secrets",
      "Missing console configuration",
      "Missing console transaction table",
      "Invalid console cursor key",
      "Invalid session key ring",
      "Invalid console session keys",
      "Invalid console registry",
      "Invalid console registry entry",
      "Console origin must be an exact HTTPS origin",
    ].find((message) => message === failure?.message) ??
    (name === "SyntaxError" ? "Invalid configuration JSON" : "Unclassified startup failure")
  console.error(JSON.stringify({ event: "startup_failed", name, code, reason }))
  process.exitCode = 1
})
