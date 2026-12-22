export type ContentFile = { path: string; text: string }

export function findReviewComments(files: ContentFile[]): string[] {
  const found: string[] = []
  for (const file of files) {
    file.text.split("\n").forEach((line, index) => {
      if (line.includes("<!--")) found.push(`${file.path}:${index + 1}`)
    })
  }
  return found
}

export function reviewGuardMessage(found: string[]): string {
  return [
    `Production build refused: ${found.length} review comment(s) remain in content/.`,
    "Strip every <!-- ... --> before publishing (they ship in the page source):",
    ...found.map((site) => `  ${site}`),
  ].join("\n")
}
