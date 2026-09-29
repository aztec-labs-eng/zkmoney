/**
 * The docs carry their review notes as HTML comments (`<!-- CONFLICT: ... -->`, `TODO`, `NAMING`,
 * and so on). Invisible on the page, but bundled into the HTML source, so they must be gone before
 * a production build. These two functions decide when that rule applies and what it finds; the
 * Vite plugin in vite.config.ts wires them into the build.
 */

export type ContentFile = { path: string; text: string }

/** Every HTML comment opener in the content, as `path:line`, in file order. */
export function findReviewComments(files: ContentFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    file.text.split("\n").forEach((line, index) => {
      if (line.includes("<!--")) found.push(`${file.path}:${index + 1}`)
    })
  }
  return found
}

/**
 * The guard applies to production builds only. `vercel build --target=production` (the release-tag
 * deploy) sets VERCEL_ENV=production; PR previews build in CI without it, and the staging slot's
 * `vercel build` reports `preview`. So preview, staging, CI checks and local builds all pass with
 * comments in place, and only the production build refuses.
 */
export function reviewGuardApplies(env: Record<string, string | undefined>): boolean {
  return env.VERCEL_ENV === "production"
}

/** The build error, listing every site so the fix is one pass over the files. */
export function reviewGuardMessage(found: string[]): string {
  return [
    `Production build refused: ${found.length} review comment(s) remain in content/.`,
    "Strip every <!-- ... --> before publishing (they ship in the page source):",
    ...found.map((site) => `  ${site}`),
  ].join("\n")
}
