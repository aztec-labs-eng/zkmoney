// Run locally from packages/launch-campaign-web after Terraform has created the campaign DB/secrets.
// Terminal 1: pnpm db:tunnel <env>
// Terminal 2: pnpm exec tsx scripts/setup-database.ts <env>
// Requires AWS CLI and a working SSO login. This does not apply Terraform or restart Lambdas.
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import pg from "pg"
import { defaultRegion, selectAwsProfile } from "./aws-profile"

type Secret = Record<string, unknown>
class SetupError extends Error {}
const region = defaultRegion(process.argv[2] ?? "staging")

// The payload goes through a 0600 file, so passwords stay out of argv and the process list.
// `file://` is resolved with an ordinary open, so /dev/stdin reads nothing from a pipe: the CLI
// rejects every payload as "Invalid JSON received".
function aws(service: string, operation: string, input: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lcw-aws-"))
  const payload = join(dir, "input.json")
  try {
    writeFileSync(payload, JSON.stringify(input), { mode: 0o600 })
    return JSON.parse(
      execFileSync(
        "aws",
        [
          service,
          operation,
          "--region",
          region,
          "--cli-input-json",
          `file://${payload}`,
          "--output",
          "json",
          "--no-cli-pager",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    )
  } catch (error) {
    // Without the CLI's own stderr every failure reads as a login problem.
    const detail = (error as { stderr?: string }).stderr?.trim()
    throw new SetupError(
      `AWS ${service} ${operation} failed; check login, permissions and resource names` +
        (detail ? `\n${detail}` : ""),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function readSecret(name: string): Secret {
  const metadata = aws("secretsmanager", "describe-secret", { SecretId: name })
  const versions = Object.values(metadata.VersionIdsToStages ?? {}) as string[][]
  if (!versions.length) return {} // Terraform creates containers without an initial value.
  if (!versions.some((stages) => stages.includes("AWSCURRENT")))
    throw new SetupError(`${name} has versions but no current value; resolve that before setup`)
  const result = aws("secretsmanager", "get-secret-value", { SecretId: name })
  let value: unknown
  try {
    value = JSON.parse(result.SecretString)
  } catch {
    throw new SetupError(`${name} must contain a JSON object`)
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new SetupError(`${name} must contain a JSON object`)
  return value as Secret
}

function saveSecret(name: string, value: Secret) {
  aws("secretsmanager", "put-secret-value", { SecretId: name, SecretString: JSON.stringify(value) })
  console.log(`Updated ${name} (values hidden)`)
}

// Amazon's published RDS CA bundle, fetched over HTTPS so trust anchors in the system store.
async function rdsCaBundle(): Promise<string> {
  const url = `https://truststore.pki.rds.amazonaws.com/${region}/${region}-bundle.pem`
  const pem = await fetch(url)
    .then((response) => (response.ok ? response.text() : ""))
    .catch(() => "")
  if (!pem.includes("-----BEGIN CERTIFICATE-----"))
    throw new SetupError(`Could not download the RDS CA bundle from ${url}`)
  return pem
}

async function main() {
  // 1. Refuse the wrong target/account before reading any credentials.
  const [tier, ...extra] = process.argv.slice(2)
  const activateRds = tier === "dev" && extra.length === 1 && extra[0] === "--activate-rds"
  if (!["dev", "staging", "prod"].includes(tier) || (extra.length && !activateRds))
    throw new SetupError("Usage: pnpm exec tsx scripts/setup-database.ts dev|staging|prod [--activate-rds (dev only)]")
  selectAwsProfile(tier)
  const expectedAccount = tier === "dev" ? "537528034684" : tier === "prod" ? "478111025638" : "482881544723"
  if (aws("sts", "get-caller-identity").Account !== expectedAccount)
    throw new SetupError(`Wrong AWS account; expected ${expectedAccount}`)
  const db = aws("rds", "describe-db-instances", {
    DBInstanceIdentifier: `launch-campaign-${tier}`,
  }).DBInstances[0]
  if (db.DBInstanceStatus !== "available" || db.DBName !== "launch_campaign")
    throw new SetupError("Campaign RDS must exist and be available")

  // 2. Connect through the existing SSM tunnel with RDS's managed master credential.
  const master = readSecret(db.MasterUserSecret.SecretArn)
  if (
    typeof master.username !== "string" ||
    typeof master.password !== "string" ||
    !master.password
  )
    throw new SetupError("Invalid RDS master credential")
  const port = Number(process.env.CAMPAIGN_DB_LOCAL_PORT ?? "15432")
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new SetupError("Invalid local tunnel port")
  // The tunnel presents RDS's own certificate: verify it against Amazon's CA bundle and the real
  // endpoint name, so a stray listener on the local port never receives the master credential.
  const connection = {
    host: "127.0.0.1",
    port,
    database: "launch_campaign",
    ssl: { ca: await rdsCaBundle(), servername: db.Endpoint.Address, rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000,
    query_timeout: 30_000,
  }
  const admin = new pg.Client({ ...connection, user: master.username, password: master.password })
  try {
    await admin.connect()
    await admin.query("SELECT pg_advisory_lock(hashtext('campaign-db-setup'))")

    // 3. Reuse any saved password, but refuse mismatched stores or another database's URL.
    const apiName = `launch-campaign-api-${tier}`
    const workerName = `launch-campaign-push-${tier}`
    const proxyName = `launch-campaign-db-proxy-${tier}`
    const api = readSecret(apiName),
      worker = readSecret(workerName),
      proxy = readSecret(proxyName)
    const passwords: string[] = []
    const replacesNeon = (value: unknown): boolean => {
      if (!activateRds || typeof value !== "string") return false
      try {
        return new URL(value).hostname.endsWith(".neon.tech")
      } catch {
        return false
      }
    }
    for (const [name, secret] of [
      [apiName, api],
      [workerName, worker],
    ] as const) {
      if (secret.DATABASE_URL === undefined || replacesNeon(secret.DATABASE_URL)) continue
      try {
        const url = new URL(String(secret.DATABASE_URL))
        if (
          !["postgres:", "postgresql:"].includes(url.protocol) ||
          url.hostname !== db.Endpoint.Address ||
          (url.port && url.port !== "5432") ||
          url.pathname !== "/launch_campaign" ||
          decodeURIComponent(url.username) !== "campaign_app" ||
          !url.password
        )
          throw new Error()
        passwords.push(decodeURIComponent(url.password))
      } catch {
        throw new SetupError(`${name}: DATABASE_URL must name this RDS database and campaign_app`)
      }
    }
    if (Object.keys(proxy).length) {
      if (
        proxy.username !== "campaign_app" ||
        typeof proxy.password !== "string" ||
        !proxy.password
      )
        throw new SetupError("Proxy secret must contain campaign_app's username and password")
      passwords.push(proxy.password)
    }
    if (new Set(passwords).size > 1)
      throw new SetupError("Saved database passwords disagree; resolve them before setup")
    const roleExists = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'campaign_app'"))
      .rowCount
    if (roleExists && !passwords.length)
      throw new SetupError("campaign_app exists without a saved password; refusing to rotate it")
    const password = passwords[0] ?? randomBytes(32).toString("hex")

    // 4. Save a new credential before CREATE ROLE so an interrupted run can resume.
    if (!roleExists) {
      if (!Object.keys(proxy).length) saveSecret(proxyName, { username: "campaign_app", password })
      await admin.query("SET password_encryption = 'scram-sha-256'")
      const statement = await admin.query(
        "SELECT format('CREATE ROLE campaign_app LOGIN PASSWORD %L', $1::text) AS sql",
        [password],
      )
      await admin.query(statement.rows[0].sql)
    }

    // 5. Prove the password works, then grant the app access to its database/schema.
    const app = new pg.Client({ ...connection, user: "campaign_app", password })
    try {
      await app.connect()
      await app.query("SELECT 1")
    } finally {
      await app.end()
    }
    await admin.query("GRANT CONNECT ON DATABASE launch_campaign TO campaign_app")
    await admin.query("GRANT ALL ON SCHEMA public TO campaign_app")

    // 6. Fill missing credentials only; preserve existing URLs and unrelated secret fields.
    if (roleExists && !Object.keys(proxy).length)
      saveSecret(proxyName, { username: "campaign_app", password })
    // Only the Lambdas read this URL: verify-full against the nodejs22 runtime's trust store, which
    // carries the RDS roots. Off-Lambda use must swap in a local sslrootcert or sslmode=no-verify.
    const databaseUrl = `postgresql://campaign_app:${encodeURIComponent(password)}@${
      db.Endpoint.Address
    }:5432/launch_campaign?sslmode=verify-full&sslrootcert=/var/runtime/ca-cert.pem`
    for (const [name, secret] of [
      [apiName, api],
      [workerName, worker],
    ] as const) {
      if (secret.DATABASE_URL === undefined || replacesNeon(secret.DATABASE_URL))
        saveSecret(name, { ...secret, DATABASE_URL: databaseUrl })
    }
    console.log("Database and secrets ready. Deploy/recycle Lambdas separately to reload secrets.")
  } finally {
    await admin.end() // Also releases the advisory lock, including on failure.
  }
}

main().catch((error) => {
  // pg/CLI error details can contain credentials; retain only safe messages and error codes.
  console.error(
    error instanceof SetupError
      ? error.message
      : `Setup failed (${error.code ?? error.name}); values hidden`,
  )
  process.exitCode = 1
})
