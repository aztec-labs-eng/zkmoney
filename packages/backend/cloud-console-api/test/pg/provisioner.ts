import { execFile, execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"

export const container = "cloud-console-test-db"
export const adminUrl = "postgres://postgres:postgres@localhost:5438/"

const script = readFileSync(
  new URL("../../../../../iac/scripts/cloud-console-reader.sh", import.meta.url),
  "utf8",
)
const generator = script
  .split("python3 - <<'PY' | psql --no-psqlrc --set ON_ERROR_STOP=1\n")[1]
  .split("\nPY")[0]

/** The SQL the provisioner feeds psql for one reader. The script's own psql/TLS handling is not exercised. */
export function provisionerSql(input: {
  database: string
  environment: string
  role: string
  password: string
}): Buffer {
  return execFileSync("python3", ["-c", generator], {
    env: {
      ...process.env,
      PGHOST: "localhost",
      PGDATABASE: input.database,
      VERIFIED_REPORT_ENVIRONMENT: input.environment,
      CLOUD_CONSOLE_READER_ROLE: input.role,
      CLOUD_CONSOLE_READER_PASSWORD: input.password,
    },
  })
}

/** Runs SQL through the container's psql as `user`; the image trusts socket logins. */
export function psql(user: string, database: string, input: Buffer | string): string {
  return execFileSync("docker", psqlArgs(user, database), {
    input,
    stdio: ["pipe", "pipe", "pipe"],
  }).toString()
}

const psqlArgs = (user: string, database: string) => [
  "exec",
  "-i",
  container,
  "psql",
  "--no-psqlrc",
  "-U",
  user,
  "-d",
  database,
  "-v",
  "ON_ERROR_STOP=1",
]

export function psqlAsync(user: string, database: string, input: Buffer | string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "docker",
      psqlArgs(user, database),
      { timeout: 15000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr, { cause: error }))
        else resolve(stdout)
      },
    )
    child.stdin!.end(input)
  })
}

export function migrationQueries(through?: string): string[] {
  const dir = new URL("../../../zkmoney-api/src/db/migrations/", import.meta.url)
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && (through === undefined || f <= through))
    .sort()
    .map((f) => readFileSync(new URL(f, dir), "utf8"))
}

export function migrationsSql(through?: string): string {
  return migrationQueries(through).join("\n")
}
