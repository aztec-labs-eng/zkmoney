/**
 * Wallet build versions: `dev`, a 40-hex commit SHA, or semver with an optional pre-release and
 * digits-only build metadata (the mobile app's build number, as in `0.0.1+202611271002`).
 */
export const APP_VERSION_PATTERN =
  /^(?:dev|[a-f0-9]{40}|\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?(?:\+\d{1,16})?)$/
