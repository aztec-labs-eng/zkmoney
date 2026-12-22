export function showDrafts(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === "development" || env.DOCS_SHOW_DRAFTS === "true"
}
