import { execFileSync } from "node:child_process"

export const BUILD_COMMIT_UNKNOWN = "unknown"

export type GitRunner = (args: string[]) => string

const runGit: GitRunner = (args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })

export function resolveBuildCommit(
  env: Record<string, string | undefined>,
  git: GitRunner = runGit,
): string {
  const ciRevision = env.VITE_APP_VERSION?.trim()
  if (ciRevision) return ciRevision
  let head: string
  try {
    head = git(["rev-parse", "HEAD"]).trim()
  } catch {
    return BUILD_COMMIT_UNKNOWN
  }
  if (!head) return BUILD_COMMIT_UNKNOWN
  try {
    return git(["status", "--porcelain"]).trim() ? `${head} (dirty)` : head
  } catch {
    return head
  }
}
