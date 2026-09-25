/** Wallet build versions: `dev`, a 40-hex commit SHA, or semver with optional pre-release. */
export const APP_VERSION_PATTERN =
  /^(?:dev|[a-f0-9]{40}|\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?)$/
