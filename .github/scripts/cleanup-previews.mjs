#!/usr/bin/env node
/**
 * List or delete staging-hosted previews whose newest object is more than three days old.
 * An unreadable PR, or an open one labelled `preview-keep`, is never deleted.
 */

import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"

const KEEP_LABEL = "preview-keep"
const USAGE = "Usage: cleanup-previews.mjs <wallet|campaign> [handle] [--prod-backed]"

function usage(message) {
  console.error(`${message}\n${USAGE}`)
  process.exit(2)
}

let prodBacked = false
const positional = []
for (const argument of process.argv.slice(2)) {
  if (argument === "--prod-backed") prodBacked = true
  else if (argument.startsWith("--")) usage(`unknown option: ${argument}`)
  else positional.push(argument)
}

const [app, handle, ...extra] = positional
if (!app || !["wallet", "campaign"].includes(app)) usage("app must be wallet or campaign")
if (extra.length) usage("too many arguments")

const handleSource =
  app === "wallet" ? "wallet-pr-([0-9]+)" : prodBacked ? "launch-pr-([0-9]+)" : "pr-([0-9]+)"
const handlePattern = new RegExp(`^${handleSource}$`)
if (handle && !handlePattern.test(handle)) usage(`invalid preview handle: ${handle}`)

const fact = prodBacked
  ? "/obsidion/staging/facts/web-wallet/prod-preview/bucket"
  : app === "wallet"
    ? "/obsidion/staging/facts/web-wallet/bucket"
    : "/launch-campaign/staging/facts/frontend/bucket"
const root = prodBacked && app === "campaign" ? "campaign/previews/" : "previews/"

function json(command, args, stderr = "inherit") {
  return JSON.parse(
    execFileSync(command, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", stderr],
    }),
  )
}

function aws(...args) {
  return json("aws", [...args, "--output", "json", "--no-cli-pager"])
}

function kept(pr) {
  try {
    const { state, labels } = json(
      "gh",
      ["pr", "view", pr, "--json", "state,labels"],
      "pipe",
    )
    return state === "OPEN" && labels.some(({ name }) => name === KEEP_LABEL)
  } catch (error) {
    const reason = error?.code === "ENOENT" ? "gh not found" : error?.message || String(error)
    console.error(`Keeping pr-${pr}: could not read its PR (${reason})`)
    return true
  }
}

const bucket = aws("ssm", "get-parameter", "--name", fact)?.Parameter?.Value
if (!bucket || bucket === "NONE") throw new Error(`Preview bucket is not provisioned: ${fact}`)

const prefix = handle ? `${root}${handle}/` : root
const objects = aws("s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix).Contents ?? []
const objectPattern = new RegExp(`^${root.replaceAll("/", "\\/")}(${handleSource})/`)
const newest = new Map()
for (const object of objects) {
  const match = objectPattern.exec(object.Key)
  if (!match) continue
  const modified = new Date(object.LastModified)
  if (Number.isNaN(modified.getTime()))
    throw new Error(`Invalid LastModified for ${object.Key}: ${object.LastModified}`)
  if (!newest.has(match[1]) || modified > newest.get(match[1])) newest.set(match[1], modified)
}

const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000
const expired = [...newest]
  .filter(([, modified]) => modified.getTime() < cutoff)
  .map(([previewHandle]) => ({ handle: previewHandle, pr: handlePattern.exec(previewHandle)[1] }))
  .filter(({ pr }) => !kept(pr))
  .sort(({ handle: left }, { handle: right }) => (left < right ? -1 : left > right ? 1 : 0))

if (handle) {
  if (!expired.some((preview) => preview.handle === handle)) {
    console.log(`Keeping ${handle}: refreshed within three days, kept by its PR, or already absent`)
  } else {
    execFileSync("aws", ["s3", "rm", "--recursive", `s3://${bucket}/${prefix}`, "--no-cli-pager"], {
      stdio: "inherit",
    })
    console.log(`Removed ${handle}; last upload ${newest.get(handle).toISOString()}`)
  }
} else {
  const output = JSON.stringify(expired)
  console.log(output)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `previews=${output}\n`)
}
