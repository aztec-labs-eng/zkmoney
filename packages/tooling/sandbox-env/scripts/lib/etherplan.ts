/**
 * Oxide's deployer, Etherplan, at the commit oxide's lockfile pins. The sandbox applies oxide's
 * own feature projects (`vendor/oxide/etherplan/features/<project>`) with it, so a feature deploys
 * on the sandbox as it does on oxide's networks.
 */
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import type { Address, Hex } from "viem"
import { REPO_ROOT } from "../sandboxPaths.js"

const run = promisify(execFile)

const OXIDE = resolve(REPO_ROOT, "vendor/oxide")
const RESOLUTION = /resolution: "etherplan@(https:\/\/github\.com\/[^#"]+)#commit=([0-9a-f]{40})"/

/** Enough for any sandbox plan: anvil's dev accounts hold 10,000 ETH. */
const MAX_SPEND_WEI = 10n ** 21n

export interface EtherplanSource {
  repo: string
  commit: string
}

/** The repository and commit of oxide's `etherplan` dependency, from its `yarn.lock`. */
export function etherplanSource(yarnLock: string): EtherplanSource {
  const [, repo, commit] = RESOLUTION.exec(yarnLock) ?? []
  if (!repo || !commit) throw new Error("vendor/oxide/yarn.lock resolves no etherplan commit")
  return { repo, commit }
}

const cacheRoot = () =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "obsidion-wallet", "etherplan")

/** Moves `build` into the cache at `dir`, unless another deploy's build got there first. */
export function publishBuild(build: string, dir: string): void {
  try {
    renameSync(build, dir)
  } catch (error) {
    // A rename onto a directory that holds files fails: the other build is there.
    if (!existsSync(join(dir, "dist/cli.js"))) throw error
  }
}

/** The Etherplan CLI at oxide's pin, built once into the cache. */
export async function etherplanCli(): Promise<string> {
  const { repo, commit } = etherplanSource(readFileSync(join(OXIDE, "yarn.lock"), "utf8"))
  const dir = join(cacheRoot(), commit)
  const cli = join(dir, "dist/cli.js")
  if (existsSync(cli)) return cli
  console.log(`Building Etherplan ${commit.slice(0, 8)} into ${dir}...`)
  mkdirSync(cacheRoot(), { recursive: true })
  const build = mkdtempSync(join(cacheRoot(), `${commit}.`))
  try {
    await run("git", ["init", "--quiet", build])
    await run("git", ["-C", build, "fetch", "--quiet", "--depth", "1", repo, commit])
    await run("git", ["-C", build, "checkout", "--quiet", "FETCH_HEAD"])
    // `prepare` builds dist/.
    await run("npm", ["ci", "--no-audit", "--no-fund", "--loglevel", "error"], { cwd: build })
    publishBuild(build, dir)
  } finally {
    rmSync(build, { recursive: true, force: true })
  }
  return cli
}

/**
 * Applies oxide's feature project `project` and returns its contracts by id. Its state lives in
 * `stateDir`, so a second apply on the same chain reuses the contracts the first made.
 */
export async function applyOxideFeature(params: {
  project: string
  rpcUrl: string
  deployerKey: Hex
  deployer: Address
  variables: Readonly<Record<string, string | number>>
  stateDir: string
}): Promise<Record<string, Address>> {
  const cli = await etherplanCli()
  const cwd = join(OXIDE, "etherplan/features", params.project)
  const state = join(params.stateDir, "state.json")
  const plan = join(params.stateDir, "plan.json")
  mkdirSync(params.stateDir, { recursive: true })
  const common = [
    "--workspace",
    "sandbox",
    "--state",
    state,
    ...Object.entries(params.variables).flatMap(([name, value]) => ["--var", `${name}=${value}`]),
  ]
  const env = {
    ...process.env,
    ETH_RPC_URL: params.rpcUrl,
    DEPLOYER_PRIVATE_KEY: params.deployerKey,
  }
  const etherplan = (args: string[]) =>
    run(process.execPath, [cli, ...args], { cwd, env, maxBuffer: 64 * 1024 * 1024 })

  console.log(`Applying oxide's ${params.project} feature with Etherplan...`)
  await etherplan([
    "plan",
    ...common,
    "--out",
    plan,
    "--deployers",
    params.deployer,
    "--max-spend-wei",
    String(MAX_SPEND_WEI),
  ])
  await etherplan(["apply", ...common, "--plan", plan, "--quiet", "--json"])
  const { stdout } = await etherplan(["output", "--workspace", "sandbox", "--state", state])
  return featureContracts(JSON.parse(stdout.slice(stdout.indexOf("{"))))
}

/** The contracts of Etherplan's `output`, by id. */
export function featureContracts(output: unknown): Record<string, Address> {
  const addresses = (output as { addresses?: Record<string, unknown> } | null)?.addresses
  if (!addresses || typeof addresses !== "object") {
    throw new Error("Etherplan output lists no addresses")
  }
  return Object.fromEntries(
    Object.entries(addresses).flatMap(([id, address]) =>
      id.startsWith("contract:") && typeof address === "string"
        ? [[id.slice("contract:".length), address as Address]]
        : [],
    ),
  )
}
