// Static production secrets live in one Secrets Manager JSON document (iac/launch-campaign
// provisions the secret; values are set out-of-band). The Lambda merges it into process.env on
// cold start; the bootstrap promise in context.ts caches the result across warm invocations.

import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"

let client: SecretsManagerClient | undefined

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
