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
