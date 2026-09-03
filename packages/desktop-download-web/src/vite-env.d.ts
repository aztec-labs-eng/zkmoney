/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" to render draft FAQ entries with a label. Set by the PR-preview build only. */
  readonly VITE_DOCS_SHOW_DRAFTS?: string
}
