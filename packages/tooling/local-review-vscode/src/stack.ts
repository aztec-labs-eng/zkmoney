import * as fs from "fs"
import * as path from "path"

// The stack files that start-review writes, and the order a stack review walks
// threads in. Free of the vscode API, so node --test runs it directly.

/** One PR of a stack: its worktree, branch, Linear sub-issue and the ref it diffs against. */
export interface StackWorktree {
  path: string
  branch: string
  issue: string
  base: string
}

/** `<git common dir>/local-review/stacks/<UMBRELLA-ID>.json`. `worktrees` is in stack order, bottom PR first. */
export interface StackFile {
  umbrella: string
  title: string
  updatedAt: string
  worktrees: StackWorktree[]
}

/** Parses a stack file. Throws an Error that names the first field it rejects. */
export function parseStack(text: string): StackFile {
  const data = JSON.parse(text) as unknown
  const obj = (value: unknown, what: string): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${what} is not an object`)
    }
    return value as Record<string, unknown>
  }
  const str = (o: Record<string, unknown>, key: string, what: string): string => {
    const value = o[key]
    if (typeof value !== "string" || !value) {
      throw new Error(`${what}.${key} is not a non-empty string`)
    }
    return value
  }
  const root = obj(data, "stack")
  if (!Array.isArray(root.worktrees)) {
    throw new Error("stack.worktrees is not an array")
  }
  return {
    umbrella: str(root, "umbrella", "stack"),
    title: typeof root.title === "string" ? root.title : "",
    updatedAt: typeof root.updatedAt === "string" ? root.updatedAt : "",
    worktrees: root.worktrees.map((value, i) => {
      const what = `stack.worktrees[${i}]`
      const w = obj(value, what)
      return {
        path: str(w, "path", what),
        branch: str(w, "branch", what),
        issue: str(w, "issue", what),
        base: str(w, "base", what),
      }
    }),
  }
}

/** The directory of the stack files, under the git common dir that every worktree shares. */
export function stacksDir(gitCommonDir: string): string {
  return path.join(gitCommonDir, "local-review", "stacks")
}

/** Every `*.json` in `dir`, by file name, each parsed or with the reason it could not be. */
export function readStacks(dir: string): { file: string; stack?: StackFile; error?: string }[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")).sort()
  } catch {
    return []
  }
  return names.map((name) => {
    const file = path.join(dir, name)
    try {
      return { file, stack: parseStack(fs.readFileSync(file, "utf8")) }
    } catch (e) {
      return { file, error: e instanceof Error ? e.message : String(e) }
    }
  })
}

/** How a stack names one of its worktrees: "ZKM-2412 · branch-name". */
export function worktreeTitle(w: StackWorktree): string {
  return `${w.issue} · ${w.branch}`
}

/**
 * The threads of several worktrees as one queue: worktree by worktree in the
 * given order, and by file then line inside each, as the Comments view lists them.
 */
export function stackQueue<T extends { filePath: string; startLine: number }>(
  sections: T[][],
): { section: number; thread: T }[] {
  return sections.flatMap((threads, section) =>
    [...threads]
      .sort((a, b) => a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine)
      .map((thread) => ({ section, thread })),
  )
}

/** One row of the Review picker. */
export type ReviewChoice =
  | { kind: "heading"; label: string }
  | { kind: "stack"; file: string; stack: StackFile; current: boolean }
  | { kind: "worktree"; root: string; branch?: string; issue?: string; window: boolean; current: boolean }
  | { kind: "unreadable"; file: string; error: string }

/**
 * The rows of the Review picker: the window's folder, then each umbrella, most
 * recently reviewed first, as a row for all its PRs and a row per worktree, then
 * the worktrees no stack names. A stack's worktree that no longer exists has no row.
 */
export function reviewChoices(
  folder: string,
  worktrees: { path: string; branch?: string }[],
  stacks: { file: string; stack?: StackFile; error?: string }[],
  reviewing: { stack?: string; root?: string },
): ReviewChoice[] {
  const branchOf = new Map(worktrees.map((w) => [w.path, w.branch]))
  const worktree = (root: string, issue?: string): ReviewChoice => ({
    kind: "worktree",
    root,
    branch: branchOf.get(root),
    issue,
    window: root === folder,
    current: root === reviewing.root,
  })
  const readable = stacks
    .filter((s): s is { file: string; stack: StackFile } => s.stack !== undefined)
    .sort((a, b) => b.stack.updatedAt.localeCompare(a.stack.updatedAt))
  const named = new Set(readable.flatMap((s) => s.stack.worktrees.map((w) => w.path)))
  const others = worktrees.filter((w) => w.path !== folder && !named.has(w.path))
  const broken = stacks.filter((s) => s.stack === undefined)
  return [
    worktree(folder),
    ...readable.flatMap(({ file, stack }): ReviewChoice[] => [
      { kind: "heading", label: [stack.umbrella, stack.title].filter(Boolean).join(" · ") },
      { kind: "stack", file, stack, current: file === reviewing.stack },
      ...stack.worktrees
        .filter((w) => branchOf.has(w.path))
        .map((w) => worktree(w.path, w.issue)),
    ]),
    ...(others.length > 0
      ? [{ kind: "heading", label: "Other worktrees" } as const, ...others.map((w) => worktree(w.path))]
      : []),
    ...(broken.length > 0
      ? [
          { kind: "heading", label: "Unreadable stack files" } as const,
          ...broken.map((s) => ({ kind: "unreadable", file: s.file, error: s.error ?? "" }) as const),
        ]
      : []),
  ]
}

/** How the panel header names a stack under review: "ZKM-2411 · 3 PRs". */
export function stackHeader(stack: StackFile): string {
  const n = stack.worktrees.length
  return `${stack.umbrella} · ${n} PR${n === 1 ? "" : "s"}`
}
