/**
 * The narrow `@obsidion/front-core` surface the registration hooks import. jsdom suites mock the
 * package with this instead of the full shim: the barrel re-exports the oxide flow, which pulls
 * `@obsidion/sdk` and its unaliased `@oxide/*` subpath imports through the browser-side transform.
 * Same underlying source modules, so the store singleton is shared with any node-env suite.
 */

export * from "../../../../front-core/src/core/services/registration"
export { normalizeTag, validateTag } from "../../../../front-core/src/utils/normalizeTag"
