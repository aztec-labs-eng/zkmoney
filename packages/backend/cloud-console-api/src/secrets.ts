import { SSMClient, GetParameterCommand, GetParametersCommand } from "@aws-sdk/client-ssm"
import { fromTemporaryCredentials } from "@aws-sdk/credential-providers"
import type { DatabaseSecret, EnvironmentConfig, SecretProvider } from "./registry.js"
import type { SessionKey } from "./auth/session.js"

const awsTimeouts = { connectionTimeout: 1000, requestTimeout: 3000 }
const centralKeys = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "SESSION_KEYS",
  "CURSOR_KEY",
  "ENVIRONMENTS",
] as const
export async function loadConsoleSecrets(
  environment = process.env,
): Promise<Record<string, string>> {
  if (![undefined, "env", "aws"].includes(environment.OBSIDION_SECRETS_SOURCE))
    throw new Error("Invalid console secret source")
  if (environment.OBSIDION_SECRETS_SOURCE !== "aws")
    return Object.fromEntries(
      centralKeys.map((key) => [key, environment[`CLOUD_CONSOLE_${key}`] ?? ""]),
    )
  const prefix = "/cloud-console/"
  const client = new SSMClient({
    region: environment.AWS_REGION,
    requestHandler: awsTimeouts,
    maxAttempts: 2,
  })
  try {
    const response = await client.send(
      new GetParametersCommand({
        Names: centralKeys.map((key) => prefix + key),
        WithDecryption: true,
      }),
    )
    if (response.InvalidParameters?.length || response.Parameters?.length !== centralKeys.length)
      throw new Error("Missing console secrets")
    return Object.fromEntries(
      response.Parameters.map((parameter) => [
        parameter.Name!.slice(prefix.length),
        parameter.Value!,
      ]),
    )
  } finally {
    client.destroy()
  }
}
export function sessionKeys(raw: string): SessionKey[] {
  const parsed = JSON.parse(raw) as { id: string; key: string }[]
  if (!Array.isArray(parsed) || parsed.length > 3) throw new Error("Invalid session key ring")
  return parsed.map((entry) => ({ id: entry.id, key: Buffer.from(entry.key, "base64url") }))
}
export class SsmDatabaseSecrets implements SecretProvider {
  private readonly clients = new Map<string, SSMClient>()
  async read(config: EnvironmentConfig): Promise<DatabaseSecret> {
    let client = this.clients.get(config.id)
    if (!client) {
      // The SDK provider refreshes expiring STS credentials for this target role.
      client = new SSMClient({
        region: config.region,
        requestHandler: awsTimeouts,
        maxAttempts: 2,
        credentials: config.roleArn
          ? fromTemporaryCredentials({
              params: {
                RoleArn: config.roleArn,
                RoleSessionName: "cloud-console",
                DurationSeconds: 900,
              },
              clientConfig: { region: config.region, requestHandler: awsTimeouts, maxAttempts: 2 },
            })
          : undefined,
      })
      this.clients.set(config.id, client)
    }
    const response = await client.send(
      new GetParameterCommand({ Name: config.parameter, WithDecryption: true }),
    )
    if (!response.Parameter?.Value || response.Parameter.Version === undefined)
      throw new Error("Missing database credential")
    const value = JSON.parse(response.Parameter.Value) as { connectionString: string; ca: string }
    if (typeof value.connectionString !== "string" || typeof value.ca !== "string")
      throw new Error("Invalid database credential")
    return {
      version: String(response.Parameter.Version),
      connectionString: value.connectionString,
      ca: value.ca,
    }
  }
  close() {
    for (const client of this.clients.values()) client.destroy()
  }
}
