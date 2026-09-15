// Static production secrets live in one Secrets Manager JSON document (iac/launch-campaign
// provisions the secret; values are set out-of-band). The Lambda merges it into process.env on
// cold start; the bootstrap promise in context.ts caches the result across warm invocations.

import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"

let client: SecretsManagerClient | undefined

/** Read only the requested keys without exposing the document through process.env. */
export async function readSecretKeys(
  secretId: string,
  keys: readonly string[],
): Promise<Record<string, string>> {
  client ??= new SecretsManagerClient({})
  const res = await client.send(new GetSecretValueCommand({ SecretId: secretId }))
  if (!res.SecretString) throw new Error("Secrets Manager returned no string document")
  const document: unknown = JSON.parse(res.SecretString)
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new Error("Secrets Manager document must be an object")
  }
  const values = document as Record<string, unknown>
  return Object.fromEntries(
    keys
      .filter((key) => typeof values[key] === "string")
      .map((key) => [key, values[key] as string]),
  )
}

export async function loadSecretsIntoEnv(secretId: string): Promise<void> {
  client ??= new SecretsManagerClient({})
  const res = await client.send(new GetSecretValueCommand({ SecretId: secretId }))
  if (!res.SecretString) throw new Error(`secret ${secretId} has no string value`)
  const values = JSON.parse(res.SecretString) as Record<string, unknown>
  for (const [key, value] of Object.entries(values)) {
    // Env vars set directly on the function win, so per-function overrides stay possible.
    if (typeof value === "string" && process.env[key] === undefined) process.env[key] = value
  }
}
