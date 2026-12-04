/**
 * The docs carry their review notes as HTML comments (`<!-- CONFLICT: ... -->`, `TODO`, `NAMING`,
 * and so on). Invisible on the page, but bundled into the HTML source, so they must be gone before
 * a production build. The Vite plugin in vite.config.ts runs these on production builds.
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

/** The build error, listing every site so the fix is one pass over the files. */
export function reviewGuardMessage(found: string[]): string {
  return [
    `Production build refused: ${found.length} review comment(s) remain in content/.`,
    "Strip every <!-- ... --> before publishing (they ship in the page source):",
    ...found.map((site) => `  ${site}`),
  ].join("\n")
}
