// Adds missing wallet paths to a live web-wallet/PROXY_ROUTES. The manifest default only reaches
// fresh seeds. Dry run unless --apply. Prints paths and versions, never parameter values.
import { aws } from "./aws.mjs"
import { addUsageProxyPaths } from "./config.mjs"

function repair(tier, apply) {
  const name = `/obsidion/${tier}/web-wallet/PROXY_ROUTES`
  const [meta] = aws(tier, [
    "ssm",
    "describe-parameters",
    "--parameter-filters",
    `Key=Name,Values=${name}`,
  ]).Parameters
  if (!meta)
    throw new Error(`${name} does not exist; seed it with iac/scripts/seed-secrets.sh ${tier}`)
  // The write below does not restate policies, so refuse rather than risk dropping them.
  if (meta.Policies?.length) throw new Error(`${name} has parameter policies; update it by hand`)
  const current = aws(tier, ["ssm", "get-parameter", "--name", name, "--with-decryption"]).Parameter
  const { value, added } = addUsageProxyPaths(tier, current.Value)
  if (added.length === 0) {
    console.log(`${name} version ${current.Version} already has every wallet usage path`)
    return
  }
  console.log(`${name} version ${current.Version} is missing ${added.join(", ")}`)
  if (!apply) {
    console.log("Dry run: nothing written. Re-run with --apply to add them.")
    return
  }
  // Restate the current settings so the overwrite cannot change them.
  const settings = [
    ["--type", meta.Type],
    ["--key-id", meta.KeyId],
    ["--tier", meta.Tier],
    ["--data-type", meta.DataType],
    ["--description", meta.Description],
    ["--allowed-pattern", meta.AllowedPattern],
  ].flatMap(([flag, setting]) => (setting ? [flag, setting] : []))
  const written = aws(tier, [
    "ssm",
    "put-parameter",
    "--name",
    name,
    "--value",
    value,
    "--overwrite",
    ...settings,
  ])
  // SSM has no conditional write; a skipped version means another writer changed it meanwhile.
  if (written.Version !== current.Version + 1)
    throw new Error(
      `${name} changed during the repair: read version ${current.Version}, ` +
        `wrote ${written.Version}; review the versions between them`,
    )
  console.log(
    `Wrote ${name} version ${written.Version}. Version ${current.Version} is the rollback.`,
  )
}

try {
  const [tier, flag, ...rest] = process.argv.slice(2)
  if (!["staging", "prod"].includes(tier) || rest.length || ![undefined, "--apply"].includes(flag))
    throw new Error("Usage: node repair-routes.mjs <staging|prod> [--apply]")
  repair(tier, flag === "--apply")
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
