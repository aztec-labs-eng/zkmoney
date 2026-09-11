import { execFileSync } from "node:child_process"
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
  return execFileSync(
    "docker",
    [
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
    ],
    { input, stdio: ["pipe", "pipe", "pipe"] },
  ).toString()
}

export function migrationsSql(): string {
  const dir = new URL("../../../zkmoney-api/src/db/migrations/", import.meta.url)
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => readFileSync(new URL(f, dir), "utf8"))
    .join("\n")
}
