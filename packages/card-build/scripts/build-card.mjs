#!/usr/bin/env node
// Builds vendor/zkmoney-card/packages/wallet/dist, the only output of the workspace package @zkmoney-card/wallet. The
// card repository builds it with its own toolchain (corepack pnpm 12, TypeScript 7), so root graph builds exclude the
// package's own script and run this one (docs/conventions/package-graph.md, "The card build boundary").
//
// The bundle needs the compiled vault and nothing else of the card build:
//   1. `corepack pnpm install --frozen-lockfile` in the card workspace.
//   2. `aztec compile --package vault` in its contracts/. The vault's Noir dependencies include the card repository's
//      own vendor/oxide, so that submodule must be checked out too.
//   3. The card repository's wallet build (scripts/build_wallet.ts): the bundle and its declarations.
//
// A stamp in dist/ names the inputs: the card and vendor/oxide commits, their uncommitted changes, this script and the
// aztec binary. With a current stamp, the script does nothing. The sandbox's card-build.sh does the full card build for
// the card services; it does not write this dist/.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, "../../..")
const CARD_DIR = resolve(REPO_ROOT, "vendor/zkmoney-card")
const CARD_OXIDE = join(CARD_DIR, "vendor/oxide")
const DIST = join(CARD_DIR, "packages/wallet/dist")
const STAMP = join(DIST, ".card-build-key")

function fail(message) {
  console.error(`card-build: ${message}`)
  process.exit(1)
}

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 30 })

// Fails when the submodule at <parent>/<path> is absent or not at the commit that its parent's index pins.
function checkPin(parent, path, init) {
  const dir = join(parent, path)
  if (!existsSync(join(dir, ".git"))) fail(`${dir} is not checked out. Run ${init}.`)
  const head = git(dir, "rev-parse", "HEAD").trim()
  const pin = git(parent, "rev-parse", `:${path}`).trim()
  if (head !== pin) fail(`${dir} is at ${head}, not at its pin ${pin}. Run ${init}.`)
  return head
}

// The aztec of the pinned Aztec version (package.json `update-versions`), as bootstrap-worktree.sh puts it on PATH.
function aztecPath() {
  const version = readFileSync(join(REPO_ROOT, "package.json"), "utf8").match(
    /--newVersion v?([0-9a-zA-Z.-]+)/,
  )?.[1]
  const bin = join(process.env.HOME ?? "", ".aztec/versions", version ?? "", "bin")
  return existsSync(join(bin, "aztec")) ? `${bin}:${process.env.PATH}` : process.env.PATH
}

const init = "`pnpm bootstrap`, or `git submodule update --init --recursive vendor/zkmoney-card`"
const cardHead = checkPin(REPO_ROOT, "vendor/zkmoney-card", init)
const oxideHead = checkPin(CARD_DIR, "vendor/oxide", init)

// The card toolchain must not see the npm and pnpm settings of the root pnpm run that started this script.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(npm|pnpm)_/i.test(name)),
)
env.PATH = aztecPath()
env.COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, env, stdio: "inherit" })

const aztec = execFileSync("sh", ["-c", "command -v aztec"], { env, encoding: "utf8" }).trim()
const key = createHash("sha256")
for (const part of [
  cardHead,
  oxideHead,
  // Uncommitted changes, untracked files included. dist/, node_modules/ and target/ are ignored.
  ...[CARD_DIR, CARD_OXIDE].flatMap((dir) => [
    git(dir, "status", "--porcelain"),
    git(dir, "diff", "HEAD"),
  ]),
  readFileSync(fileURLToPath(import.meta.url), "utf8"),
  realpathSync(aztec),
]) {
  key.update(part).update("\0")
}
const digest = key.digest("hex")
if (
  existsSync(join(DIST, "index.js")) &&
  existsSync(STAMP) &&
  readFileSync(STAMP, "utf8").trim() === digest
) {
  console.log("card-build: current")
  process.exit(0)
}

rmSync(STAMP, { force: true })
run(CARD_DIR, "corepack", "pnpm", "install", "--frozen-lockfile")
run(join(CARD_DIR, "contracts"), "aztec", "compile", "--package", "vault")
run(CARD_DIR, "corepack", "pnpm", "--filter", "@zkmoney-card/wallet", "run", "build")
writeFileSync(STAMP, `${digest}\n`)
