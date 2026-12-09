import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test, type TestContext } from "node:test"

const repository = resolve(import.meta.dirname, "../../../..")
const deployctl = "packages/tooling/deployctl"
const target = "playground/migr-a"
const service = "obsidion-plyg-migr-a-resolver-service"
const commit = "1".repeat(40)

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "plyg-resolver-infra-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (path: string, content: string, mode?: number) => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content, { mode })
  }
  const bin = (name: string, content: string) => write(`bin/${name}`, `#!${process.execPath}\n${content}`, 0o755)
  cpSync(join(repository, deployctl, "bash"), join(root, deployctl, "bash"), { recursive: true })
  mkdirSync(join(root, "iac", "playground", "app"), { recursive: true })
  write("iac/scripts/seed-secrets.sh", "#!/bin/bash\nexit 0\n", 0o755)
  write("target.json", JSON.stringify({
    target, environment: "playground", deployment: "migr-a", profilePrefix: "plyg-migr-a",
    resourcePrefix: "obsidion-plyg-migr-a", ssmPrefix: "/obsidion/plyg/deployments/migr-a",
    generation: "v6", awsRegion: "eu-west-2", awsAccountId: "123456789012",
    terraformRoot: "playground/app", domain: "migr-a.plyg.zk.money", listenerPriority: 1400,
    stateBucket: "test-state", stateKey: "iac/envs/plyg/deployments/migr-a/terraform.tfstate", zkmoneyApi: false,
  }))
  bin("node", `
const fs = require("node:fs"), path = require("node:path")
if (process.argv[2].endsWith("write_resolved_target.ts")) {
  fs.mkdirSync(path.dirname(process.argv[4]), {recursive: true})
  fs.copyFileSync("target.json", process.argv[4])
} else if (!process.argv[2].endsWith("check_database.ts")) process.exit(99)
`)
  bin("aws", `
const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2)
const { spawnSync } = require("node:child_process")
const arg = name => args[args.indexOf(name) + 1]
const operation = args.slice(0, 2).join(" ")
switch (operation) {
  case "sts get-caller-identity":
    console.log("123456789012"); break
  case "ssm get-parameter":
    console.log({
      "/obsidion/plyg/facts/foundation": JSON.stringify({
        core: {ecs_cluster_arn: "arn:aws:ecs:eu-west-2:123456789012:cluster/obsidion-plyg-cluster"},
        catalog_bucket: "test-catalog"
      }),
      "/obsidion/plyg/deployments/migr-a/facts/backend/ecr-url": "123456789012.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg",
      "/obsidion/plyg/deployments/migr-a/facts/backend/buildcache-url": "NONE",
    }[arg("--name")]); break
  case "ecs describe-services":
    if (arg("--services") !== "${service}" || !arg("--cluster").endsWith("cluster/obsidion-plyg-cluster")) process.exit(99)
    if (process.env.SERVICE_RESULT === "denied") process.exit(254)
    console.log(process.env.SERVICE_RESULT); break
  case "ecs describe-task-definition":
    if (arg("--task-definition") !== "${service}" && arg("--task-definition") !== "obsidion-plyg-migr-a-account-service") process.exit(99)
    switch (process.env.TASK_RESULT) {
      case "denied":
        console.error("An error occurred (AccessDeniedException) when calling the DescribeTaskDefinition operation: Unable to describe task definition.")
        process.exit(254)
      case "missing":
      case undefined:
        console.error("An error occurred (ClientException) when calling the DescribeTaskDefinition operation: Unable to describe task definition.")
        process.exit(254)
      default: console.log(process.env.TASK_RESULT)
    }
    break
  case "s3api put-object": {
    if (process.env.DENY_RECOVERY === "true") process.exit(254)
    const dest = path.join(process.env.TEST_ROOT, "s3", arg("--bucket"), arg("--key"))
    fs.mkdirSync(path.dirname(dest), {recursive: true})
    fs.copyFileSync(arg("--body"), dest)
    fs.appendFileSync(process.env.TEST_ROOT + "/events", "recover\\n")
    if (process.env.COMPETING_PLAN) {
      const competing = spawnSync("bash", ["${deployctl}/bash/infra/prepare_infra.sh", "--target", "${target}"], {
        cwd: process.env.TEST_ROOT,
        env: {...process.env, PLAN: process.env.COMPETING_PLAN},
        encoding: "utf8"
      })
      if (competing.status !== 0) {
        console.error(competing.stderr)
        process.exit(99)
      }
    }
    console.log("fixture-version")
    break
  }
  case "ecr describe-images":
    console.error("An error occurred (ImageNotFoundException)")
    process.exit(254)
  case "ecr get-login-password":
    console.log("unused"); break
  default: process.exit(99)
}
`)
  bin("terraform", `
const fs = require("node:fs"), args = process.argv.slice(2)
switch (args[0]) {
  case "init": break
  case "plan": fs.writeFileSync(args.find(arg => arg.startsWith("-out=")).slice(5), process.env.PLAN); break
  case "show": console.log(args[1] === "-json" ? fs.readFileSync(args.at(-1), "utf8") : "fixture plan"); break
  case "apply":
    fs.copyFileSync(args.at(-1), process.env.TEST_ROOT + "/applied-plan.json")
    fs.appendFileSync(process.env.TEST_ROOT + "/events", "apply\\n")
    process.exit(75)
  default: process.exit(99)
}
`)
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync("bash", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${root}/bin:${process.env.PATH}`,
        TEST_ROOT: root,
        GITHUB_STEP_SUMMARY: join(root, "summary"),
        DEPLOY_TARGETS_DIR: join(root, "targets"),
        TF_VAR_playground_resolver: "null",
        ...env,
      },
    })
  return { root, run, write, bin }
}

test("omitting the resolver runtime is safe only when the exact ECS service and task family are absent or inactive", (t) => {
  const { run } = fixture(t)
  const missing = JSON.stringify({ services: [], failures: [{ arn: service, reason: "MISSING" }] })
  const found = (status: string) => JSON.stringify({ services: [{ serviceName: service, status }], failures: [] })
  const cases = [
    [missing, "missing", true],
    [found("INACTIVE"), "INACTIVE", true],
    [found("ACTIVE"), "missing", false],
    [found("DRAINING"), "INACTIVE", false],
    [missing, "ACTIVE", false],
    [missing, "denied", false],
    ["denied", "missing", false],
    [found("MISSING"), "missing", false],
    [JSON.stringify({ services: [], failures: [{ arn: `${service}-old`, reason: "MISSING" }] }), "missing", false],
  ] as const
  for (const [response, task, safe] of cases) {
    const result = run([
      "-ec", `source ${deployctl}/bash/lib/deploy_common.sh; source ${deployctl}/bash/lib/infra_common.sh;
        load_target ${target}; check_playground_resolver_stage`,
    ], { SERVICE_RESULT: response, TASK_RESULT: task })
    assert.equal(result.status === 0, safe, `${response} / ${task}: ${result.stderr}`)
  }
})

test("resolver recovery and apply use the same private plan despite a concurrent prepare", (t) => {
  const { root, run } = fixture(t)
  const runtime = {
    name_registry_address: `0x${"1".repeat(40)}`,
    resolver_address: `0x${"2".repeat(40)}`,
    deposit_token_addresses: [`0x${"3".repeat(40)}`],
    operator_address: `0x${"4".repeat(40)}`,
    source_commit: commit,
    image_digest: `sha256:${"a".repeat(64)}`,
  }
  const recovery = join(root, "s3/test-catalog/playgrounds/plyg-migr-a/infra/resolver-runtime-input.json")
  const args = [`${deployctl}/bash/infra/deploy_infra.sh`, "--target", target]
  const env = {
    TF_VAR_playground_resolver: JSON.stringify({ runtime: { ...runtime, image_digest: `sha256:${"b".repeat(64)}` } }),
    PLAN: JSON.stringify({ variables: { playground_resolver: { value: {
      runtime: { ...runtime, extra: "not a resolver field" },
    } } } }),
    COMPETING_PLAN: JSON.stringify({ variables: { playground_resolver: { value: {
      runtime: { ...runtime, image_digest: `sha256:${"c".repeat(64)}` },
    } } } }),
  }
  const denied = run(args, { ...env, DENY_RECOVERY: "true" })
  assert.notEqual(denied.status, 0)
  assert.equal(existsSync(join(root, "events")), false)
  assert.equal(existsSync(recovery), false)

  const failedApply = run(args, env)
  assert.equal(failedApply.status, 75, failedApply.stderr)
  assert.match(failedApply.stdout, /resolver-runtime-input\.json \(version fixture-version\)/)
  assert.equal(readFileSync(join(root, "events"), "utf8"), "recover\napply\n")
  assert.deepEqual(JSON.parse(readFileSync(recovery, "utf8")), { runtime })
  assert.equal(readFileSync(join(root, "applied-plan.json"), "utf8"), env.PLAN)
  assert.equal(readFileSync(join(root, ".deploy-state/terraform/plyg-migr-a/tfplan"), "utf8"), env.COMPETING_PLAN)
})

test("resolver-only image loads fresh checkout bytes even when IMAGE_CONTEXT holds stale source", (t) => {
  const { root, run, write, bin } = fixture(t)
  cpSync(join(repository, "packages/backend/images.json"), join(root, "packages/backend/images.json"))
  write("image-source.txt", "current checkout")
  write("stale/image-source.txt", "previous checkout")
  bin("git", `
const fs = require("node:fs")
const args = process.argv.slice(2)
const problem = process.env.OXIDE_CHECKOUT
if (args[0] === "-C" && args[1] === "vendor/oxide") {
  if (args[2] === "rev-parse") console.log(problem === "wrong-gitlink" ? "2".repeat(40) : "${commit}")
  if (args[2] === "diff" && (problem === "dirty" ||
    (problem === "dirty-after-copy" && fs.existsSync("tracked-files-listed")))) process.exit(1)
  if (args[2] === "submodule" && args[3] === "foreach" && problem === "nested-dirty") process.exit(1)
  process.exit(0)
}
switch (args[0]) {
  case "rev-parse": console.log("${commit}"); break
  case "ls-files":
    fs.writeFileSync("tracked-files-listed", "1")
    process.stdout.write("image-source.txt\\0"); break
  case "submodule":
    if (args[1] === "status") console.log((problem === "wrong-pin" ? "+" : " ") + "${commit}" + " vendor/oxide")
    break
  case "diff": break
  default: process.exit(99)
}
`)
  bin("docker", `
const fs = require("node:fs"), args = process.argv.slice(2)
if (args[0] === "login") fs.readFileSync(0)
else if (args[0] === "buildx" && args[1] === "build") {
  const source = fs.readFileSync(args[2] + "/image-source.txt", "utf8")
  fs.writeFileSync("built.json", JSON.stringify({source, tag: args[args.indexOf("--tag") + 1]}))
} else process.exit(99)
`)
  const args = [`${deployctl}/bash/backend/prepare_backend.sh`, "--target", target, "--services", "resolver-service"]
  const env = { IMAGE_CONTEXT: join(root, "stale") }
  for (const problem of ["dirty", "nested-dirty", "wrong-pin", "wrong-gitlink", "dirty-after-copy"]) {
    const rejected = run(args, { ...env, OXIDE_CHECKOUT: problem })
    assert.notEqual(rejected.status, 0, problem)
    assert.match(rejected.stderr, /resolver image requires/)
    assert.equal(existsSync(join(root, "built.json")), false)
  }
  const result = run(args, env)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(join(root, "built.json"), "utf8")), {
    source: "current checkout",
    tag: `123456789012.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg:resolver-service-${commit}`,
  })
})
