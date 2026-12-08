/**
 * Wallet build versions: `dev`, a 40-hex commit SHA, or semver with an optional pre-release and
 * digits-only build metadata (the mobile app's build number, as in `0.0.1+202611271002`).
 */
export const APP_VERSION_PATTERN =
  /^(?:dev|[a-f0-9]{40}|\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?(?:\+\d{1,16})?)$/

/**
 * The mobile app's oldest build that may still run: a release, with the platform's build number
 * when the release alone can't tell builds apart, as in `0.0.1+202612031200`. The app reports its
 * own version in the same form.
 */
export const MINIMUM_VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:\+\d{1,16})?$/
