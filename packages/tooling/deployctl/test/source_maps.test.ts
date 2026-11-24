import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { test } from "node:test"

const REPOSITORY = resolve(import.meta.dirname, "../../../..")
const WEB = "packages/tooling/deployctl/bash/web"
const DIST = "packages/web-wallet/dist"
const SOURCE_MAPS = "packages/web-wallet/dist-source-maps"
const COMMIT = "139e9160c70743ae562523fc87319318e6234820"

/** A temporary repository root holding `files`: a path alone holds itself as its content. */
function workspace(files: (string | [path: string, content: string])[]) {
  const root = mkdtempSync(join(tmpdir(), "source-maps-"))
  for (const file of files) {
    const [path, content] = typeof file === "string" ? [file, file] : file
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

interface Call {
  name: string
  args: string[]
  token: string | null
  awsSession: string[]
}

/** Puts `name` on the workspace's PATH. Each call records what it was given, then runs `body`. */
function standIn(root: string, name: string, body = "") {
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(
    join(root, "bin", name),
    `#!${process.execPath}
const fs = require("node:fs")
const path = require("node:path")
fs.appendFileSync(${JSON.stringify(join(root, "calls.jsonl"))}, JSON.stringify({
  name: ${JSON.stringify(name)},
  args: process.argv.slice(2),
  token: process.env.SENTRY_AUTH_TOKEN ?? null,
  awsSession: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"].filter(
    (name) => name in process.env,
  ),
}) + "\\n")
${body}
`,
  )
  chmodSync(join(root, "bin", name), 0o755)
}

const calls = (root: string): Call[] =>
  existsSync(join(root, "calls.jsonl"))
    ? readFileSync(join(root, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : []

const filesIn = (root: string, dir: string) =>
  readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(join(root, dir), join(entry.parentPath, entry.name)))
    .sort()

function run(root: string, script: string, args: string[], env: Record<string, string> = {}) {
  const { SENTRY_AUTH_TOKEN: _token, SENTRY_PROJECT: _project, ...inherited } = process.env
  return spawnSync("bash", [script, ...args], {
    cwd: root,
    env: { ...inherited, PATH: `${root}/bin:${process.env.PATH}`, ...env },
    encoding: "utf8",
  })
}

test("the build wrapper moves the build's source maps out of dist, with their release", () => {
  const root = workspace([
    ["scripts/passkeys/assert-target.mjs", ""],
    `${SOURCE_MAPS}/assets/from-an-earlier-build.js.map`,
  ])
  try {
    standIn(
      root,
      "pnpm",
      `for (const file of ["index.html", "assets/a.js", "assets/a.js.map", "worker.js.map"]) {
  fs.mkdirSync(path.dirname(path.join(${JSON.stringify(DIST)}, file)), { recursive: true })
  fs.writeFileSync(path.join(${JSON.stringify(DIST)}, file), file)
}`,
    )
    const built = run(root, join(REPOSITORY, WEB, "build_wallet_bundle.sh"), ["staging"], {
      DEPLOY_TARGETS_DIR: join(root, "targets"),
      VITE_ADMISSION_GATE: "true",
      VITE_PASSKEY_ENVIRONMENT: "staging",
      VITE_APP_VERSION: COMMIT,
    })
    assert.equal(built.status, 0, built.stderr)
    assert.deepEqual(calls(root).at(-1)?.args.slice(-3), ["build", "--sourcemap", "hidden"])
    assert.deepEqual(filesIn(root, DIST), ["assets/a.js", "index.html"])
    assert.deepEqual(filesIn(root, SOURCE_MAPS), ["assets/a.js.map", "release", "worker.js.map"])
    assert.equal(
      readFileSync(join(root, SOURCE_MAPS, "assets/a.js.map"), "utf8"),
      "assets/a.js.map",
    )
    assert.equal(readFileSync(join(root, SOURCE_MAPS, "release"), "utf8"), `${COMMIT}\n`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a publish refuses a bundle that holds a source map, before it uploads anything", () => {
  for (const map of ["assets/a.js.map", "worker.js.map"]) {
    const root = workspace([
      ...["index.html", "link.html", "request.html", "pay.html"].map((page) => `${DIST}/${page}`),
      `${DIST}/assets/sqlite3.wasm`,
      `${DIST}/assets/sqlite3-opfs-async-proxy.js`,
      `${DIST}/${map}`,
    ])
    try {
      mkdirSync(join(root, WEB), { recursive: true })
      cpSync(
        join(REPOSITORY, WEB, "publish_wallet_bundle.sh"),
        join(root, WEB, "publish_wallet_bundle.sh"),
      )
      standIn(root, "aws")
      const published = run(root, join(root, WEB, "publish_wallet_bundle.sh"), ["staging"])
      assert.equal(published.status, 1, map)
      assert.match(
        published.stderr,
        new RegExp(`${DIST}/${map} is a source map`.replaceAll(".", "\\.")),
      )
      assert.deepEqual(calls(root), [], map)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

const orgToken = (payload: Record<string, unknown>) =>
  `sntrys_${Buffer.from(JSON.stringify(payload)).toString("base64")}_${Buffer.alloc(32, 7)
    .toString("base64")
    .replace(/=+$/, "")}`
const US = { iat: 1, url: "https://sentry.io", region_url: "https://us.sentry.io", org: "acme" }
const US_TOKEN = orgToken(US)
const RELEASE = ["releases", "new", "--org", "acme", "--project", "wallet", COMMIT]
const UPLOAD = [
  ...["sourcemaps", "upload", "--org", "acme", "--project", "wallet", "--release", COMMIT],
  ...["--url-prefix", "~/", "--strict", "--wait", DIST, SOURCE_MAPS],
]

const uploads: {
  name: string
  token?: string
  project?: string
  /** null: the build recorded none. */
  release?: string | null
  maps?: boolean
  status: number
  says: RegExp
  uploaded: boolean
}[] = [
  {
    name: "a US organization token",
    token: US_TOKEN,
    project: "wallet",
    status: 0,
    says: /^$/,
    uploaded: true,
  },
  { name: "no token", project: "wallet", status: 0, says: /not uploaded/, uploaded: false },
  { name: "no project", token: US_TOKEN, status: 0, says: /not uploaded/, uploaded: false },
  {
    name: "an EU organization token",
    token: orgToken({ ...US, region_url: "https://de.sentry.io" }),
    project: "wallet",
    status: 1,
    says: /US region/,
    uploaded: false,
  },
  {
    name: "an organization token of another Sentry host",
    token: orgToken({ ...US, url: "https://sentry.example.com" }),
    project: "wallet",
    status: 1,
    says: /US region/,
    uploaded: false,
  },
  {
    name: "an organization token that names no region",
    token: orgToken({ iat: 1, url: "https://sentry.io", org: "acme" }),
    project: "wallet",
    status: 1,
    says: /US region/,
    uploaded: false,
  },
  {
    name: "an organization token that names no organization",
    token: orgToken({ iat: 1, url: "https://sentry.io", region_url: "https://us.sentry.io" }),
    project: "wallet",
    status: 1,
    says: /names no organization/,
    uploaded: false,
  },
  {
    name: "a personal token",
    token: `sntryu_${"a".repeat(64)}`,
    project: "wallet",
    status: 1,
    says: /organization token/,
    uploaded: false,
  },
  {
    name: "a bundle built without its commit",
    token: US_TOKEN,
    project: "wallet",
    release: "",
    status: 1,
    says: /no commit as their release/,
    uploaded: false,
  },
  {
    name: "a bundle built with a short commit",
    token: US_TOKEN,
    project: "wallet",
    release: COMMIT.slice(0, 7),
    status: 1,
    says: /no commit as their release/,
    uploaded: false,
  },
  {
    name: "a build that recorded no release",
    token: US_TOKEN,
    project: "wallet",
    release: null,
    status: 1,
    says: /no commit as their release/,
    uploaded: false,
  },
  {
    name: "a build that left no source maps",
    token: US_TOKEN,
    project: "wallet",
    maps: false,
    status: 1,
    says: /no source maps/,
    uploaded: false,
  },
]

test("source maps go to Sentry only with a US organization token, which stays out of sight", () => {
  for (const { name, token, project, release = COMMIT, maps = true, ...expected } of uploads) {
    const root = workspace([
      `${DIST}/assets/a.js`,
      ...(release === null ? [] : [[`${SOURCE_MAPS}/release`, `${release}\n`] as [string, string]]),
      ...(maps ? [`${SOURCE_MAPS}/assets/a.js.map`] : []),
    ])
    try {
      standIn(root, "sentry-cli")
      const upload = run(root, join(REPOSITORY, WEB, "upload_wallet_source_maps.sh"), [], {
        ...(token ? { SENTRY_AUTH_TOKEN: token } : {}),
        ...(project ? { SENTRY_PROJECT: project } : {}),
        AWS_ACCESS_KEY_ID: "the deploy's key id",
        AWS_SECRET_ACCESS_KEY: "the deploy's secret",
        AWS_SESSION_TOKEN: "the deploy's session token",
      })
      const output = upload.stdout + upload.stderr
      assert.equal(upload.status, expected.status, `${name}: ${output}`)
      assert.match(output.trim(), expected.says, name)
      assert.deepEqual(
        calls(root),
        expected.uploaded
          ? [RELEASE, UPLOAD].map((args) => ({ name: "sentry-cli", args, token, awsSession: [] }))
          : [],
        name,
      )
      if (token) assert.ok(!output.includes(token), name)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})
