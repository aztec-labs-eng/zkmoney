import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs"
import { relative, resolve, sep } from "node:path"
import type { FingerprintOptions, Plan, Project, Script, Unit } from "./types.ts"

type Input = {
  path: string
  key: string
  valid: boolean
  shared?: boolean
  gitlink?: boolean
  dotenv?: boolean
}
type Member = Project & { gitlink: boolean }
const scripts: Script[] = ["build", "test", "typecheck"]
const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const
const slash = (value: string) => value.split(sep).join("/")
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")
const stable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    )
  return value
}
const hash = (value: unknown) => digest(JSON.stringify(stable(value)))
const git = (root: string, args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  })
const envFile = (path: string) => /(?:^|\/)\.env(?:\..*)?$/.test(path) && !path.endsWith(".example")

function fileInput(root: string, path: string): Input {
  try {
    const absolute = resolve(root, path)
    const stat = lstatSync(absolute)
    const type = stat.isSymbolicLink() ? "link" : stat.isFile() ? "file" : "unsupported"
    const bytes =
      type === "link"
        ? hash([readlinkSync(absolute), digest(readFileSync(absolute))])
        : type === "file"
          ? readFileSync(absolute)
          : ""
    return {
      path,
      key: hash([type, stat.mode & 0o777, digest(bytes)]),
      valid: type !== "unsupported",
    }
  } catch {
    return { path, key: hash(["missing", path]), valid: false }
  }
}

function inputsFor(root: string, options: FingerprintOptions) {
  const inputs: Input[] = []
  const outputs = Object.values(options.outputsByPackage ?? {})
    .flat()
    .filter((path) => path && path !== ".")
  const generated = new Set(options.generatedInputs ?? [])
  const generatedPath = (path: string) =>
    generated.has(path) || outputs.some((output) => path === output || path.startsWith(`${output}/`))
  const cleanGitlinks = new Set<string>()
  const tracked = git(root, ["ls-files", "--stage", "-z"]).split("\0").filter(Boolean)
  for (const entry of tracked) {
    const match = /^(\d+) ([a-f\d]+) (\d)\t([\s\S]+)$/.exec(entry)
    if (!match) throw new Error("unrecognized Git index entry")
    const [, mode, revision, stage, path] = match
    if (mode === "160000") {
      const submodule = resolve(root, path)
      const initialized = existsSync(resolve(submodule, ".git"))
      const clean =
        !initialized ||
        (git(submodule, ["rev-parse", "HEAD"]).trim() === revision &&
          git(submodule, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])
            .split("\0")
            .filter(Boolean)
            .every((entry) => entry.startsWith("?? ") && generatedPath(`${path}/${entry.slice(3)}`)))
      if (clean) cleanGitlinks.add(path)
      inputs.push({
        path,
        key: hash(["gitlink", revision]),
        valid: stage === "0" && clean,
        shared: true,
        gitlink: true,
      })
    } else {
      const input = fileInput(root, path)
      inputs.push({ ...input, valid: input.valid && stage === "0" })
    }
  }
  for (const path of git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean))
    if (!generatedPath(path)) inputs.push(fileInput(root, path))
  const ignored = git(root, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "-z",
    "--",
    ".env*",
    "**/.env*",
  ])
  for (const path of ignored.split("\0").filter(Boolean)) {
    if (!envFile(path) || /(?:^|\/)(?:node_modules|dist|dest|target|build|coverage|\.git)\//.test(path)) continue
    inputs.push({ ...fileInput(root, path), dotenv: true })
  }
  const dirty = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])
    .split("\0")
    .filter(Boolean)
    .some((entry) =>
      entry.startsWith("?? ")
        ? !generatedPath(entry.slice(3))
        : !(entry.startsWith(" ") && cleanGitlinks.has(entry.slice(3))),
    )
  return { inputs, dirty }
}

function dependencyClosure(name: string, byName: Map<string, Member>) {
  const names = new Set<string>()
  let missing = false
  const visit = (current: string) => {
    if (names.has(current)) return
    names.add(current)
    const project = byName.get(current)
    if (!project) {
      missing = true
      return
    }
    if (project.gitlink) return
    for (const field of fields)
      for (const [dependency, version] of Object.entries(project.manifest[field] ?? {}))
        if (byName.has(dependency) || version.startsWith("workspace:")) visit(dependency)
  }
  visit(name)
  return { names, missing }
}

function buildOutputs(project: Project, outputsByPackage: Record<string, string[]>) {
  if (Object.hasOwn(outputsByPackage, project.name)) return outputsByPackage[project.name]
  const command = project.manifest.scripts?.build ?? ""
  if (command.split("&&").every((part) => /^\s*tsc\b[^;&|]*\s--noEmit\b(?!\s+false\b)/.test(part))) return []
  if (/^\s*rm\s+-rf\s+(?:\.\/)?dist\s*&&/.test(command)) return [`${project.path}/dist`]
  return null
}

export function fingerprintUnits(plan: Plan, options: FingerprintOptions): Unit[] {
  if (plan.version !== 6) throw new Error(`unsupported CI plan version: ${plan.version}`)
  const { context, capabilityOwners, outputsByPackage = {} } = options
  const root = resolve(options.root)
  let inputs: Input[] = []
  let unavailable = false
  let gitContext: [string, boolean] | undefined
  try {
    const result = inputsFor(root, options)
    inputs = result.inputs.sort((a, b) => a.path.localeCompare(b.path))
    gitContext = [git(root, ["rev-parse", "HEAD"]).trim(), result.dirty]
  } catch {
    unavailable = true
  }
  const gitlinks = inputs.filter((input) => input.gitlink).map((input) => input.path)
  const projects = options.projects.map((project): Member => {
    const path = slash(project.path ?? relative(root, project.root!))
    return {
      ...project,
      path,
      root: resolve(project.root ?? resolve(root, path)),
      gitlink: gitlinks.some((link) => path.startsWith(`${link}/`)),
    }
  })
  const byName = new Map(projects.map((project) => [project.name, project]))
  for (const input of inputs)
    if (options.globalInputs?.some((prefix) => input.path.startsWith(prefix))) input.shared = true
  const owners = [...projects]
    .filter((project) => project.path && !project.path.startsWith("../"))
    .sort((a, b) => b.path.length - a.path.length)
  const ownerByPath = new Map(
    inputs.map(({ path }) => [
      path,
      owners.find((project) => path === project.path || path.startsWith(`${project.path}/`))?.name,
    ]),
  )
  const isSharedInput = (input: Input) =>
    input.shared || !ownerByPath.get(input.path) || /^(?:scripts|\.github)\//.test(input.path)
  const contextValid = Boolean(context?.runtime?.trim() && context?.environment?.trim())
  const sharedKey = hash([
    "ci-cache-inputs-v1",
    context ?? null,
    process.version,
    process.platform,
    process.arch,
    inputs.filter(isSharedInput).map(({ path, key }) => [path, key]),
  ])
  const unknown = (plan.outsideWorkspaceFiles?.length ?? 0) > 0
  const units: Omit<Unit, "outputs" | "key" | "cacheable" | "reason">[] = scripts.flatMap((script) =>
    (plan.tasks[script] ?? []).map((task) => ({
      ...task,
      id: `${task.package}:${script}`,
      script,
    })),
  )
  for (const [capability, enabled] of Object.entries(plan.capabilities))
    if (enabled && Object.hasOwn(capabilityOwners, capability))
      units.push({
        id: `capability:${capability}`,
        package: capabilityOwners[capability],
        script: null,
        command: null,
        capability,
      })
  return units.map((unit) => {
    const closure = dependencyClosure(unit.package, byName)
    const selected = inputs.filter((input) => isSharedInput(input) || closure.names.has(ownerByPath.get(input.path)!))
    const members = [...closure.names]
      .sort()
      .map((name) => byName.get(name))
      .filter((member): member is Member => Boolean(member && !member.gitlink))
    const project = byName.get(unit.package)
    const vite = members.some((member) => /\bvite\s+build\b/.test(member.manifest.scripts?.build ?? ""))
    let reason: string | null = null
    if (!contextValid) reason = "runtime context is required"
    else if (unavailable) reason = "Git inputs are unavailable"
    else if (unknown) reason = "unknown planner input"
    else if (closure.missing) reason = "workspace dependency is unavailable"
    else if (selected.some((input) => !input.valid)) reason = "input is missing or unreadable"
    else if (selected.some((input) => input.dotenv || envFile(input.path)))
      reason = "local dotenv input requires fresh execution"
    else if (vite && context?.mutableProfile) reason = "mutable build profile requires fresh execution"
    if (!unit.capability && (!project || !unit.script || project.manifest.scripts?.[unit.script] !== unit.command))
      reason = "task declaration does not match the workspace"
    const outputs = unit.script === "build" && project ? buildOutputs(project, outputsByPackage) : []
    return {
      ...unit,
      outputs,
      key: hash([
        sharedKey,
        unit.id,
        unit.command,
        members.map(({ name, manifest }) => [name, manifest]),
        selected.map(({ path, key }) => [path, key]),
        vite ? gitContext : null,
        outputs,
      ]),
      cacheable: !reason,
      reason,
    }
  })
}
