import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { resolveTarget, targetEnvironment } from "./target.ts"
import { composeRelease } from "./release.ts"
import { bundleDigest, verifyBundle, verifyPasskeyTarget } from "./bundle.ts"

const [action, selection, output, extra, images] = process.argv.slice(2)
if (!selection) throw new Error("Usage: cli.ts <resolve|bundle|record> <target> [output.json]")
const root = resolve(import.meta.dirname, "../../../..")
const target = resolveTarget(root, selection)
if (action === "bundle") {
  const directory = resolve(output!)
  verifyPasskeyTarget(target, directory)
  writeFileSync(
    `${directory}/deployment-build.json`,
    JSON.stringify({
      registrationMode: target.registrationMode,
      target: target.target,
      generation: target.generation,
      origin: target.walletOrigin,
      rpId: target.passkeyRpId,
      profileId: target.expectedProfileId,
      gitSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
      bundleSha256: bundleDigest(directory),
    }) + "\n",
  )
} else if (action === "verify-bundle") {
  verifyBundle(target, resolve(output!))
} else if (action === "record") {
  const bundle = verifyBundle(target, resolve(extra!))
  process.stdout.write(
    JSON.stringify(
      composeRelease(
        target,
        JSON.parse(readFileSync(output!, "utf8")),
        bundle,
        JSON.parse(readFileSync(images!, "utf8")),
      ),
      null,
      2,
    ) + "\n",
  )
} else if (action !== "resolve") {
  throw new Error(`Unknown deployment action: ${action}`)
} else if (output) {
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, JSON.stringify(target, null, 2) + "\n")
} else {
  process.stdout.write(JSON.stringify(target, null, 2) + "\n")
}
if (
  action === "resolve" &&
  process.env.GITHUB_ENV &&
  process.env.DEPLOY_WRITE_GITHUB_ENV === "true"
) {
  const values = targetEnvironment(target)
  appendFileSync(
    process.env.GITHUB_ENV,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  )
}
