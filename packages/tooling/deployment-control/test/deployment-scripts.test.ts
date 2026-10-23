import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"

const repository = resolve(import.meta.dirname, "../../../..")

test("deployment failures preserve bindings, exclude funding races, and retain immutable source profiles", () => {
  const root = mkdtempSync(join(tmpdir(), "deployment-scripts-"))
  try {
    for (const path of [
      ".github/scripts",
      "packages/contracts",
      "packages/tooling",
      "deployments/dev",
      "targets",
      "bin",
      "s3",
    ]) {
      mkdirSync(join(root, path), { recursive: true })
    }
    cpSync(
      join(repository, "packages/tooling/deployment-control"),
      join(root, "packages/tooling/deployment-control"),
      {
        recursive: true,
        filter: (path) => !path.includes("node_modules"),
      },
    )
    for (const script of [
      "target-env.sh",
      "read-ssm-facts.sh",
      "contracts-binding.sh",
      "contracts-lease.sh",
      "publish-manifest.sh",
    ]) {
      cpSync(join(repository, ".github/scripts", script), join(root, ".github/scripts", script))
    }
    const write = (file: string, value: unknown) =>
      writeFileSync(join(root, file), JSON.stringify(value))
    write("targets/dev.json", {
      network: "testnet",
      l1RpcUrl: "https://l1.example.com",
      awsAccountId: "537528034684",
      awsRegion: "eu-west-2",
      ssmPrefix: "/obsidion/dev",
      shared: { l1ChainId: 11155111 },
    })
    const generation = (major: number) =>
      write("packages/contracts/package.json", {
        dependencies: { "@aztec/aztec.js": `${major}.2.0` },
      })
    generation(5)
    const binding = {
      nodeUrl: "https://node.example.com",
      rollupVersion: "123",
      nameRegistry: `0x${"2".repeat(40)}`,
      oxide: {
        manifestUrl: "https://oxide.example.com/v4.json",
        portal: `0x${"1".repeat(40)}`,
        expectedGitSha: "a".repeat(40),
      },
    }
    write("deployments/dev/migration-a.json", {
      schemaVersion: 1,
      installation: "migration-a",
      owner: "qa",
      listenerPriority: 1000,
      generations: { v5: binding, v6: { ...binding, rollupVersion: "456" } },
    })
    writeFileSync(
      join(root, "bin/aws"),
      `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path")
const args = process.argv.slice(2), option = key => args[args.indexOf(key) + 1]
const key = option("--key"), file = path.join(process.env.FAKE_S3, key || "unused")
if (args[0] === "ssm") {
  fs.appendFileSync(path.join(process.env.FAKE_S3, "ssm-paths"), option("--name") + "\\n")
  console.log("installation-state"); process.exit(0)
}
if (args[1] === "get-object") {
  if (!fs.existsSync(file)) { console.error("NoSuchKey"); process.exit(1) }
  fs.copyFileSync(file, args[args.length - 1])
} else if (args[1] === "head-object") {
  if (!fs.existsSync(file)) { console.error("Not Found"); process.exit(1) }
  console.log(JSON.stringify({ETag:'"etag"', Metadata:{gitsha:"a".repeat(40)}}))
} else if (args[1] === "list-objects-v2") {
  console.log(JSON.stringify({Contents:[{Key:"profiles/v5/0.1.0.json"}]}))
} else if (args[1] === "put-object") {
  if (args.includes("--if-none-match") && fs.existsSync(file)) { console.error("PreconditionFailed"); process.exit(1) }
  fs.copyFileSync(option("--body"), file); console.log('"etag"')
} else if (args[1] === "delete-object") fs.unlinkSync(file)
else { console.error("Unexpected AWS call"); process.exit(1) }
`,
      { mode: 0o755 },
    )
    const run = (script: string, ...args: string[]) =>
      spawnSync("bash", [join(root, ".github/scripts", script), ...args], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, FAKE_S3: join(root, "s3") },
      })
    assert.equal(run("contracts-binding.sh", "check", "dev/migration-a").status, 0)
    assert.equal(run("contracts-binding.sh", "pending", "dev/migration-a").status, 0)
    assert.equal(run("contracts-binding.sh", "check", "dev/migration-a").status, 0)
    generation(6)
    const blocked = run("contracts-binding.sh", "check", "dev/migration-a")
    assert.equal(blocked.status, 1, blocked.stderr)
    assert.match(blocked.stderr, /Resume it/)
    generation(5)
    assert.equal(run("contracts-binding.sh", "settled", "dev/migration-a").status, 0)
    generation(6)
    assert.equal(run("contracts-binding.sh", "check", "dev/migration-a").status, 0)
    const failed = run(
      "contracts-lease.sh",
      "dev/migration-a",
      "bash",
      "-c",
      "exit 17",
    )
    assert.equal(failed.status, 17, failed.stderr)
    assert.equal(existsSync(join(root, "s3/contracts-lease.json")), false)
    write("s3/contracts-lease.json", { owner: "another process" })
    const locked = run(
      "contracts-lease.sh",
      "dev/migration-a",
      "bash",
      "-c",
      "exit 99",
    )
    assert.equal(locked.status, 1)
    assert.match(locked.stderr, /Cannot acquire installation contract lease/)
    assert.deepEqual(JSON.parse(readFileSync(join(root, "s3/contracts-lease.json"), "utf8")), {
      owner: "another process",
    })
    assert.ok(
      readFileSync(join(root, "s3/ssm-paths"), "utf8")
        .trim()
        .split("\n")
        .every(
          (path) => path === "/obsidion/dev/deployments/migration-a/facts/deploy/state-bucket",
        ),
    )

    generation(5)
    const out = join(root, "profiles")
    mkdirSync(out)
    mkdirSync(join(root, "s3/profiles/v5"), { recursive: true })
    const source = {
      profileId: "dev-migration-a-v5",
      network: "testnet",
      current: "0.1.0",
      shared: { rollupVersion: "123" },
      versions: { "0.1.0": { gitSha: "a".repeat(40), nodeUrl: "https://source.example.com" } },
    }
    write("s3/profiles/v5/0.1.0.json", source)
    writeFileSync(
      join(root, "bin/facts"),
      "#!/usr/bin/env bash\necho installation-config\necho EDIST\n",
      { mode: 0o755 },
    )
    writeFileSync(join(root, "bin/pnpm"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 })
    write("profiles/dev-migration-a-v5.lineage.json", {
      previousGenerationProfile: null,
      predecessorProfile: null,
    })
    const publish = (action: string) =>
      spawnSync(
        "bash",
        [
          join(root, ".github/scripts/publish-manifest.sh"),
          action,
          "dev/migration-a",
          "a".repeat(40),
        ],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${root}/bin:${process.env.PATH}`,
            FAKE_S3: join(root, "s3"),
            MANIFEST_DIR: out,
            READ_SSM_FACTS_BIN: join(root, "bin/facts"),
          },
        },
      )
    const composed = publish("infra")
    assert.equal(composed.status, 0, composed.stderr)
    assert.equal(
      JSON.parse(readFileSync(join(out, "dev-migration-a-v5.json"), "utf8")).current,
      "0.2.0",
    )
    write("profiles/dev-migration-a-v5.json", {
      ...source,
      versions: {
        "0.1.0": { ...source.versions["0.1.0"], nodeUrl: "https://changed.example.com" },
      },
    })
    const immutable = publish("finalize")
    assert.equal(immutable.status, 1, immutable.stderr)
    assert.match(immutable.stderr, /named installation versions are immutable/)
    assert.deepEqual(
      JSON.parse(readFileSync(join(root, "s3/profiles/v5/0.1.0.json"), "utf8")),
      source,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
