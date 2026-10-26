#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createPlan, workspaceProjects, capabilityOwners } from "./ci-plan.mjs"
import { commandsForPlan } from "./run-ci-plan.mjs"
import { cacheContext } from "../packages/tooling/ci-runner/src/context.ts"
import {
  executeCachedPlan,
  prepareCachePlan,
  recordResults,
  trustedWriter,
} from "../packages/tooling/ci-runner/src/cache.ts"
import { createStore } from "../packages/tooling/ci-runner/src/store.ts"
import { prOverlay } from "../packages/tooling/ci-runner/src/overlay.ts"
import type { Envelope, Options, Plan, Project } from "../packages/tooling/ci-runner/src/types.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const isPullRequest = (env: NodeJS.ProcessEnv) =>
  env.GITHUB_EVENT_NAME === "pull_request" && /^refs\/pull\/\d+\/merge$/.test(env.GITHUB_REF ?? "")
export function optionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  projects: Project[] = workspaceProjects(),
): Options {
  const file = resolve(root, ".github/ci-cache.json")
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}
  const context = cacheContext(env)
  const shared =
    context &&
    env.CI_CACHE_URL &&
    env.CI_CACHE_UNAVAILABLE !== "true" &&
    (env.GITHUB_ACTIONS !== "true" || env.CI_CACHE_URL.startsWith("s3://"))
      ? createStore(env.CI_CACHE_URL, { writable: trustedWriter(env) })
      : undefined
  const pullRequest = Boolean(shared) && isPullRequest(env)
  return {
    root,
    projects,
    capabilityOwners,
    context,
    outputsByPackage: settings.outputs ?? {},
    generatedInputs: settings.generatedInputs ?? [],
    globalInputs: ["packages/tooling/ci-runner/"],
    fresh: env.CI_CACHE_FRESH === "true",
    observe: !shared || env.CI_CACHE_MODE !== "reuse",
    store: pullRequest
      ? prOverlay(createStore(resolve(root, ".context/ci-cache-pr"), { writable: true }), shared)
      : shared,
    resultsOnly: pullRequest,
    publishStore:
      shared && env.CI_CACHE_PUBLISH_DIR
        ? createStore(resolve(root, env.CI_CACHE_PUBLISH_DIR), { writable: true })
        : undefined,
    evidence: {
      commit: env.GITHUB_SHA ?? null,
      run: env.GITHUB_RUN_ID ?? null,
      attempt: env.GITHUB_RUN_ATTEMPT ?? null,
    },
  }
}

export async function runCachedFromEnv(
  plan: Plan,
  execute: (plan: Plan) => Promise<void>,
  env = process.env,
): Promise<Plan> {
  const options = optionsFromEnv(env)
  const envelope: Envelope = env.CI_CACHE_PLAN_JSON
    ? JSON.parse(env.CI_CACHE_PLAN_JSON)
    : await prepareCachePlan(plan, options)
  return executeCachedPlan(envelope, execute, options)
}

async function main(args: string[]): Promise<void> {
  const command = args.shift()
  const value = (flag: string) => {
    const index = args.indexOf(flag)
    return index < 0 ? undefined : args[index + 1]
  }
  if (command === "record") {
    const options = optionsFromEnv(process.env, [])
    if (!options.store || (!trustedWriter() && !isPullRequest(process.env))) {
      console.log("CI cache: publication disabled")
      return
    }
    await recordResults(JSON.parse(process.env.CI_CACHE_PLAN_JSON!), JSON.parse(process.env.RESULTS!), options)
    return
  }
  const path = value("--plan")
  const plan: Plan = path ? JSON.parse(readFileSync(path === "-" ? 0 : path, "utf8")) : createPlan()
  if (command === "prepare") {
    const envelope = await prepareCachePlan(plan, optionsFromEnv())
    const output = value("--out")
    if (output) writeFileSync(output, JSON.stringify(envelope, null, 2))
    else console.log(JSON.stringify(envelope))
  } else if (command === "run") {
    await runCachedFromEnv(plan, async (execution) => {
      for (const { command, args } of commandsForPlan(execution))
        execFileSync(command, args, { cwd: root, env: { ...process.env, CI: "true" }, stdio: "inherit" })
    })
  } else throw new Error("Usage: ci-cache.ts prepare|run [--plan FILE|-] [--out FILE] | record")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(String(error))
    process.exitCode = 1
  })
