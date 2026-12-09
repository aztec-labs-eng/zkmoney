import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { playgroundAssignmentsKey } from "@obsidion/l1-deployer/playground-assignments"
import { playgroundChain } from "./chain.js"
import { frameworkClaim, fundClaimFpc, object, type JournalStore } from "./funding.js"
import { activeTarget, fundingNodeBinding, sharedAssignments } from "./targets.js"

const { awsAccountId, awsRegion } = JSON.parse(
  readFileSync(new URL("../../../../../targets/playground.json", import.meta.url), "utf8"),
) as { awsAccountId: string; awsRegion: string }
const manifestBucket = `obsidion-plyg-manifest-${awsAccountId}`

const job = "Maintain Playground ClaimFPC"

function aws(args: string[], tolerated: readonly string[] = []): unknown {
  const result = spawnSync(
    "aws",
    ["--region", awsRegion, "--output", "json", "--no-cli-pager", ...args],
    {
      encoding: "utf8",
      timeout: 45_000,
    },
  )
  if (result.status !== 0) {
    const error = tolerated.find((code) => result.stderr?.includes(`(${code})`))
    if (error) return error
    throw new Error(`AWS ${args.slice(0, 2).join(" ")} failed`)
  }
  return JSON.parse(result.stdout)
}

function get(directory: string, bucket: string, key: string) {
  const args = [
    "s3api",
    "get-object",
    "--bucket",
    bucket,
    "--key",
    key,
    "--expected-bucket-owner",
    awsAccountId,
  ]
  const file = join(directory, "s3-read")
  try {
    const result = aws([...args, file], ["NoSuchKey", "AccessDenied"])
    if (result === "NoSuchKey") return
    if (result === "AccessDenied") {
      const listing = object(
        aws([
          "s3api",
          "list-objects-v2",
          "--bucket",
          bucket,
          "--expected-bucket-owner",
          awsAccountId,
          "--prefix",
          key,
          "--max-keys",
          "1",
          "--no-paginate",
        ]),
      )
      if (listing.KeyCount === 0) return
      throw new Error("S3 ClaimFPC object read denied")
    }
    const { ETag } = object(result)
    if (typeof ETag !== "string" || !/^"[a-f0-9-]+"$/.test(ETag)) {
      throw new Error("S3 object has no valid ETag")
    }
    return { bytes: readFileSync(file), etag: ETag }
  } finally {
    rmSync(file, { force: true })
  }
}

function journalStore(directory: string, bucket: string, key: string): JournalStore {
  return {
    read() {
      const snapshot = get(directory, bucket, key)
      if (snapshot) return { etag: snapshot.etag, value: JSON.parse(snapshot.bytes.toString()) }
    },
    write(value, etag) {
      const file = join(directory, "journal-write")
      writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: "wx" })
      try {
        const result = object(
          aws([
            "s3api",
            "put-object",
            "--bucket",
            bucket,
            "--key",
            key,
            "--expected-bucket-owner",
            awsAccountId,
            "--body",
            file,
            "--content-type",
            "application/json",
            "--cache-control",
            "no-store",
            ...(etag ? ["--if-match", etag] : ["--if-none-match", "*"]),
          ]),
        )
        if (typeof result.ETag !== "string" || !/^"[a-f0-9-]+"$/.test(result.ETag)) {
          throw new Error("S3 ClaimFPC journal write returned no ETag")
        }
        return result.ETag
      } finally {
        rmSync(file, { force: true })
      }
    },
  }
}

function parameter(prefix: string, path: string, decrypt = false, optional = false) {
  const result = aws(
    [
      "ssm",
      "get-parameter",
      "--name",
      `${prefix}/${path}`,
      ...(decrypt ? ["--with-decryption"] : []),
    ],
    optional ? ["ParameterNotFound"] : undefined,
  )
  if (result === "ParameterNotFound") return ""
  const { Value } = object(object(result).Parameter)
  if (typeof Value !== "string" || !Value.trim()) throw new Error(`Empty SSM parameter: ${path}`)
  return Value
}

async function main() {
  if (
    process.argv.length !== 2 ||
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.GITHUB_WORKFLOW !== job ||
    process.env.GITHUB_REF !== "refs/heads/main"
  ) {
    throw new Error("ClaimFPC funding must run under the protected playground maintenance workflow")
  }
  const config: unknown = JSON.parse(process.env.PLAYGROUND_CLAIM_FPC_NODE_BINDINGS ?? "{}")
  const recoveryScope =
    process.env.GITHUB_EVENT_NAME === "workflow_dispatch"
      ? process.env.PLAYGROUND_CLAIM_FPC_RECOVERY_SCOPE?.trim()
      : undefined
  if (object(aws(["sts", "get-caller-identity"])).Account !== awsAccountId) {
    throw new Error("ClaimFPC maintenance AWS account mismatch")
  }
  const work = mkdtempSync(join(tmpdir(), "playground-funding-"))
  try {
    const catalog = get(work, manifestBucket, playgroundAssignmentsKey)
    if (!catalog) {
      if (recoveryScope) throw new Error("Recovery requires a verified shared assignment")
      console.log("No verified shared playground catalog")
      return
    }
    const assignments = sharedAssignments(JSON.parse(catalog.bytes.toString())).filter(
      ([scope]) => !recoveryScope || scope === recoveryScope,
    )
    if (recoveryScope && assignments.length !== 1) {
      throw new Error("Recovery requires exactly one verified shared playground")
    }
    let failed = false
    for (const [scope, assignment] of assignments) {
      const directory = mkdtempSync(join(work, `${scope}-`))
      let stage = "active wallet and assignment"
      try {
        const prefix = `/obsidion/plyg/deployments/${scope.slice("plyg-".length)}`
        const profileBucket = parameter(prefix, "facts/config-service/bucket", false, true)
        const profile =
          profileBucket && profileBucket !== "NONE"
            ? get(directory, profileBucket, "profiles/v6/current.json")
            : undefined
        const target = await activeTarget({
          scope,
          assignment,
          bucket: manifestBucket,
          profile: profile && JSON.parse(profile.bytes.toString()),
          readCandidate: (ref) => {
            const candidate = get(directory, manifestBucket, ref.path)
            if (!candidate) throw new Error("Assigned playground candidate is missing")
            return candidate.bytes
          },
          fetch,
        })
        if (!target) {
          if (recoveryScope) throw new Error("Recovery requires an active wallet")
          console.log(`${scope}: no matching active wallet profile`)
          continue
        }
        stage = "original wallet deploy state"
        const stateBucket = parameter(prefix, "facts/deploy/state-bucket")
        const graphState = get(
          directory,
          stateBucket,
          `${scope}/v6/${target.portal}/testnet/state.json`,
        )
        if (
          graphState &&
          frameworkClaim(JSON.parse(graphState.bytes.toString()), target.recipient) !== undefined
        ) {
          throw new Error("Recover the wallet deployment's pending ClaimFPC claim first")
        }
        stage = "protected Sepolia node and registered wallet"
        const secrets = {
          node: fundingNodeBinding(config, scope),
          signing: () => ({
            admin: parameter(prefix, "deploy/ADMIN_SECRET_KEY", true),
            password: parameter(prefix, "deploy/FPC_PASSWORD", true),
          }),
          l1RpcUrl: parameter(prefix, "common/L1_RPC_URL", true),
        }
        const chain = await playgroundChain(target, secrets, directory)
        stage = "protected ClaimFPC journal or claim receipt"
        const result = await fundClaimFpc({
          identity: `${target.identity}/${chain.rollup}`,
          recipient: target.recipient,
          stateDir: directory,
          store: journalStore(directory, stateBucket, `${scope}/v6/claim-fpc-topup.json`),
          balance: chain.balance,
          run: chain.run,
          waitForCheckpoint: chain.waitForCheckpoint,
          now: Date.now,
          allowRecovery: scope === recoveryScope,
        })
        console.log(`${scope}: ${result}`)
        if (recoveryScope && result !== "resumed" && result !== "confirmed") failed = true
      } catch {
        failed = true
        console.error(`${scope}: ClaimFPC maintenance failed; check ${stage}`)
      }
    }
    if (failed) process.exitCode = 1
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

await main().catch(() => {
  console.error(
    "Playground ClaimFPC maintenance refused: check the workflow, AWS account and catalog",
  )
  process.exitCode = 1
})
