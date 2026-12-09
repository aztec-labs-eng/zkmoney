import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"

const repo = resolve(import.meta.dirname, "../../../..")
const deployctl = "packages/tooling/deployctl"
const portal = `0x${"a".repeat(40)}`
const factory = `0x${"b".repeat(40)}`
const legacy = "https://global-dev.oxide.dev.zk.money/v6/global-dev/apps/releases.json"
const digest = (value) => createHash("sha256").update(value).digest("hex")
const buildCanaries = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "OXIDE_PAT",
  "GIT_CONFIG_VALUE_1",
  "WEB_WALLET_NODE_URL",
  "WEB_WALLET_L1_RPC_URL",
  "NODE_URL",
  "VITE_NODE_URL",
  "VITE_NODE_API_KEY",
  "VITE_L1_RPC_URL",
  "VITE_V5_ARCHIVE_NODE_URL",
  "VITE_V5_ARCHIVE_NODE_API_KEY",
  "PLYG_V6_NODE_URL",
]
const noBuildCanaries = `
  for name in ${buildCanaries.join(" ")}; do
    [[ ! -v "$name" ]] || { echo "build inherited $name" >&2; exit 1; }
  done`

function run(root, env, script, ...args) {
  return spawnSync("bash", [join(root, deployctl, script), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
  })
}

test("dispatch accepts legacy and wallet-only without AWS and refuses unimplemented writes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "playground-dispatch-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { DEPLOYMENT: "alice", GITHUB_REF: "refs/heads/main" }
  const dispatch = (overrides) =>
    run(repo, { ...env, ...overrides }, "bin/deployctl", "playground", "dispatch", root)
  assert.equal(
    dispatch({ OPERATION: "legacy", LEGACY_URL: legacy, LEGACY_PORTAL: portal }).status,
    0,
  )
  assert.equal(dispatch({ OPERATION: "wallet-only" }).status, 0)
  for (const OPERATION of ["prepare", "wallet-only"]) {
    assert.match(
      dispatch({ OPERATION, GITHUB_REF: "refs/heads/topic" }).stderr,
      /requires reviewed main/,
    )
  }
  assert.match(
    dispatch({ OPERATION: "legacy", BRIDGE_URL: legacy }).stderr,
    /requires oxide_manifest_url/,
  )
  assert.match(
    dispatch({ OPERATION: "wallet-only", BRIDGE_URL: legacy }).stderr,
    /only accepted in prepare/,
  )
  assert.match(
    dispatch({ OPERATION: "wallet-only", NODE_OVERRIDE: legacy }).stderr,
    /overrides are not accepted/,
  )
  for (const OPERATION of ["activate", "relayer-only", "teardown", "recreate", "migrate"]) {
    const result = dispatch({ OPERATION })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /unavailable: protected owner apply/)
  }
})

function harness(t) {
  const root = mkdtempSync(join(tmpdir(), "playground-lifecycle-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pkg = join(root, deployctl)
  cpSync(join(repo, deployctl, "bash"), join(pkg, "bash"), { recursive: true })
  cpSync(join(repo, deployctl, "bin"), join(pkg, "bin"), { recursive: true })
  symlinkSync(join(repo, deployctl, "src"), join(pkg, "src"))
  const s3Profile = join(root, "store.json")
  const cdnProfile = join(root, "cdn.json")
  const manifest = join(root, "app.json")
  const journal = join(root, "journal.json")
  const log = join(root, "effects")
  const env = {
    LOG: log,
    S3_PROFILE: s3Profile,
    CDN_PROFILE: cdnProfile,
    APP: manifest,
    JOURNAL: journal,
    DEPLOY_TARGETS_DIR: join(root, ".deploy-state/targets"),
    PATH: `${root}/bin:${process.env.PATH}`,
    READ_SSM_FACTS_BIN: join(root, "bin/facts"),
  }
  function executable(path, body) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { mode: 0o755 })
  }
  executable("bin/facts", "echo test-bucket")
  executable(
    "bin/git",
    `case "$1" in diff) ;; rev-parse) echo "${"c".repeat(40)}" ;; *) exit 99 ;; esac`,
  )
  executable(
    "bin/aws",
    `
    case "$1 $2" in
      "sts get-caller-identity") echo 537528034684 ;;
      "ssm get-parameter")
        echo '{"catalog_bucket":"obsidion-plyg-manifest-537528034684","manifest_bucket":"obsidion-plyg-manifest-537528034684"}' ;;
      "s3api list-objects-v2")
        if { [ "$8" = profiles/ ] && [ -f "$S3_PROFILE" ]; } ||
           { [ "$8" = plyg-alice/ ] && [ "\${HAS_GRAPH_STATE:-}" = yes ]; }; then
          echo 1
        else
          echo 0
        fi ;;
      "s3api get-object")
        case "$6" in
          */current.json) file="$S3_PROFILE" ;;
          */claim-fpc-topup.json) file="$JOURNAL" ;;
          *) exit 99 ;;
        esac
        if [ -f "$file" ]; then cp "$file" "\${@: -1}"
        else echo NoSuchKey >&2; exit 254; fi ;;
      *) echo "$*" >> "$LOG"; exit 99 ;;
    esac`,
  )
  executable(
    "bin/curl",
    `
    while [ "$1" != --output ]; do shift; done
    case "\${@: -1}" in
      */profiles/v6/current.json) cp "$CDN_PROFILE" "$2" ;;
      */apps/revisions/*.json) cp "$APP" "$2" ;;
      *) exit 99 ;;
    esac
    printf 200`,
  )
  mkdirSync(join(root, "packages/generation-v5/scripts"), { recursive: true })
  writeFileSync(join(root, "packages/generation-v5/scripts/check.mjs"), "")
  executable("scripts/bootstrap-worktree.sh", `${noBuildCanaries}\necho "bootstrap $*" >> "${log}"`)
  executable(
    `${deployctl}/bash/contracts/check_manifest_factory.sh`,
    `
    jq -e --arg portal '${portal}' --arg factory '${factory}' \\
      '.portal == $portal and .accountFactory == $factory' "$PLAYGROUND_WALLET_INPUT" > /dev/null
    echo factory >> "${log}"`,
  )
  executable(
    `${deployctl}/bash/web/prepare_web.sh`,
    `
    ${noBuildCanaries}
    cmp "$BAKE_PROFILE_DIR/plyg-alice-v6.json" "${s3Profile}"
    cmp "$PLAYGROUND_ACTIVE_PROFILE" "${s3Profile}"
    echo build >> "${log}"
    if [ -f "${root}/change-current" ]; then echo '{}' > "${s3Profile}"; fi`,
  )
  executable(`${deployctl}/bash/web/deploy_web.sh`, `echo "publish $*" >> "$LOG"`)

  const app = JSON.stringify({
    schemaVersion: "5",
    deployments: [
      {
        deploymentType: "oxide-app",
        deploymentId: "dep-plyg-alice",
        chainId: "11155111",
        rollupVersion: "123",
        accountFactory: factory,
        bridges: [{ key: "dai", portal }],
      },
    ],
  })
  writeFileSync(manifest, app)
  const url = `https://cdn.alice.plyg.zk.money/manifest/v6/plyg-alice/apps/revisions/${digest(
    app,
  )}.json`
  function active(manifestUrl = url) {
    const profile = {
      profileId: "plyg-alice-v6",
      network: "testnet",
      shared: { l1ChainId: 11155111, rollupVersion: "123" },
      current: "0.1.0",
      versions: { "0.1.0": { schemaVersion: "1", oxide: { manifestUrl, portal } } },
    }
    for (const path of [s3Profile, cdnProfile]) writeFileSync(path, JSON.stringify(profile))
  }
  return {
    root,
    env,
    active,
    executable,
    journal,
    manifest,
    cdnProfile,
    effects: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  }
}

test("wallet-only builds and publishes static files from the exact active profile and app", (t) => {
  const h = harness(t)
  h.active()
  const r = run(
    h.root,
    { ...h.env, ...Object.fromEntries(buildCanaries.map((name) => [name, "canary"])) },
    "bin/deployctl",
    "playground",
    "wallet-only",
    "--target",
    "playground/alice",
  )
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(h.effects(), [
    "bootstrap build:web-deps",
    "factory",
    "build",
    "publish --target playground/alice --assets-only",
  ])
})

test("wallet-only refuses mismatched CDN bytes, app bytes, or a changed current profile", (t) => {
  for (const broken of ["cdn", "app", "changed-current"]) {
    const h = harness(t)
    h.active()
    if (broken === "cdn") writeFileSync(h.cdnProfile, "{}")
    if (broken === "app") writeFileSync(h.manifest, "{}")
    if (broken === "changed-current") writeFileSync(join(h.root, "change-current"), "")
    const r = run(
      h.root,
      h.env,
      "bin/deployctl",
      "playground",
      "wallet-only",
      "--target",
      "playground/alice",
    )
    assert.notEqual(r.status, 0, broken)
    assert.deepEqual(
      h.effects(),
      broken === "changed-current" ? ["bootstrap build:web-deps", "factory", "build"] : [],
    )
  }
})

test("permanent and unchanged legacy go_live stay usable, but candidate publication and unresolved funding stop all release effects", (t) => {
  const h = harness(t)
  const live = (target, env, ...args) =>
    run(
      h.root,
      { ...h.env, OXIDE_MANIFEST_URL: legacy, OXIDE_PORTAL: portal, ...env },
      "bash/lib/go_live.sh",
      "--target",
      target,
      ...args,
    )
  h.active(legacy)
  assert.equal(live("staging", { PLAYGROUND_WALLET_INPUT: "/stale/file" }).status, 0)
  assert.equal(live("playground/alice", {}).status, 0)
  assert.match(
    live("playground/alice", { OXIDE_MANIFEST_URL: `${legacy}?other` }).stderr,
    /differs? from the active Oxide binding/,
  )
  for (const pin of [
    { PLAYGROUND_WALLET_INPUT: "/candidate" },
    { PERIPHERY_RESOLVED_TARGET: "/source" },
  ]) {
    assert.match(
      live("playground/alice", pin, "--backend", "--web").stderr,
      /without verified relayer activation/,
    )
  }
  h.active()
  assert.match(
    live("playground/alice", {}, "--backend", "--web").stderr,
    /already uses a bridge app revision/,
  )
  h.active(legacy)
  for (const status of ["pending", "running"]) {
    writeFileSync(h.journal, JSON.stringify({ version: 1, status, txHash: `0x${"c".repeat(64)}` }))
    assert.match(
      live("playground/alice", {}, "--backend", "--web").stderr,
      /ClaimFPC journal is unresolved/,
    )
  }
  assert.deepEqual(h.effects(), [])
})

test("legacy contracts refuse an existing binding without proof even when the URL and Portal match", (t) => {
  const h = harness(t)
  h.executable(
    `${deployctl}/bash/contracts/run_contract_deployer.sh`,
    `echo contract-deploy >> "$LOG"`,
  )
  const deploy = (env = {}) =>
    run(
      h.root,
      { ...h.env, OXIDE_MANIFEST_URL: legacy, OXIDE_PORTAL: portal, ...env },
      "bin/deployctl",
      "contracts",
      "deploy",
      "--target",
      "playground/alice",
    )
  h.active(legacy)
  assert.match(deploy().stderr, /require independent binding proof/)
  rmSync(h.env.S3_PROFILE)
  assert.match(deploy({ HAS_GRAPH_STATE: "yes" }).stderr, /require independent binding proof/)
  assert.deepEqual(h.effects(), [])
  const fresh = deploy()
  assert.equal(fresh.status, 0, fresh.stderr)
  assert.deepEqual(h.effects(), ["contract-deploy"])
})

test("prepare checks the pinned artifact, then relay compatibility, then only the ownerless dry plan", (t) => {
  const h = harness(t)
  const scope = "plyg-alice"
  const snapshot = "{}"
  const sha256 = digest(snapshot)
  const file = `bridge-${sha256}.json`
  const out = join(h.root, "receipt.json")
  const target = JSON.stringify({
    source: { snapshot: { sha256, file } },
    policy: { relayer: "shared" },
  })
  writeFileSync(join(h.root, `${scope}.json`), target)
  writeFileSync(join(h.root, file), "{} ")
  h.executable(
    "bin/node",
    `
    case "$2" in
      periphery_context) echo '{"region":"eu-west-2","accountId":"537528034684"}' ;;
      relayer_playground_check_reservation)
        echo compatibility >> "$LOG"
        [ "\${CONFLICT:-}" != yes ] ;;
      relayer_playground_reconcile)
        [ "$#" -eq 4 ] && [ "$4" = --plan ]
        echo reconcile-plan >> "$LOG" ;;
      plan_playground_root)
        echo dry-plan >> "$LOG"
        plan="$(dirname "$1")/../etherplan/deployment/.etherplan/$TARGET_ENVIRONMENT"
        mkdir -p "$plan"
        echo '{}' > "$plan/plan.json"
        echo '{"varFileSha256":"${"d".repeat(64)}"}' > "$3/inputs.json" ;;
      *) exit 99 ;;
    esac`,
  )
  mkdirSync(join(h.root, "packages/tooling/l1-deployer/dist"), { recursive: true })
  const prepare = (overrides = {}) =>
    run(
      h.root,
      { ...h.env, DEPLOYMENT: "alice", SOURCE_SHA256: digest(target), ...overrides },
      "bin/deployctl",
      "playground",
      "prepare",
      h.root,
      out,
    )
  assert.match(prepare({ SOURCE_SHA256: "e".repeat(64) }).stderr, /target does not match/)
  assert.match(prepare().stderr, /Bridge snapshot does not match/)
  assert.deepEqual(h.effects(), [])
  writeFileSync(join(h.root, file), snapshot)
  assert.notEqual(prepare({ CONFLICT: "yes" }).status, 0)
  assert.deepEqual(h.effects(), ["compatibility"])
  assert.equal(existsSync(out), false)
  const r = prepare()
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(h.effects(), ["compatibility", "compatibility", "dry-plan"])
  const result = JSON.parse(readFileSync(out, "utf8"))
  assert.equal(result.stage, "dry-plan-only")
  assert.equal(result.bridgeSha256, sha256)
  assert.equal(result.planSha256, digest("{}\n"))
  const request = join(h.root, "request.json")
  writeFileSync(request, JSON.stringify({ scope, mode: "remove" }))
  const relayer = run(
    h.root,
    { ...h.env, DEPLOYMENT: "alice", SOURCE_SHA256: result.targetSha256 },
    "bin/deployctl",
    "playground",
    "relayer-plan",
    h.root,
    request,
  )
  assert.equal(relayer.status, 0, relayer.stderr)
  assert.deepEqual(h.effects(), ["compatibility", "compatibility", "dry-plan", "reconcile-plan"])
})
