# cloud-console

The staff Reports UI uses the cloud-console API on the same origin. Google sign-in, sessions, environment access, source registries, query limits, and database reads belong to `packages/backend/cloud-console-api`. The browser uses `@obsidion/front-core/cloud-console`; that subpath imports only React and core types.

Run `pnpm --filter @obsidion/cloud-console build` from the repository root. It builds the existing SDK → front-core dependency chain, the web design system, and this application. Contract artifacts and the pinned Oxide submodules must be initialized as required by those packages. The API serves `packages/cloud-console/dist` in the combined release. `build:app` rebuilds only this application's final stage after its dependencies have been built.

Run `pnpm --filter @obsidion/front-core test:cloud-console` for the HTTP client and stale-request tests. Run `pnpm --filter @obsidion/cloud-console test` after building for the browser fixture suite. Install Chromium with `pnpm --filter @obsidion/cloud-console exec playwright install chromium` if needed. Tests start a local preview on port 5440 and intercept API requests with synthetic fixtures; they do not prove a real Google login or a deployed database connection. Screenshots are written to the Playwright output directory.

Environment, source, metadata filters, and detail IDs are encoded in the URL. Free-text search lives only in the current tab and is sent in POST bodies. Search is cleared on a reload or environment/source switch. There is no browser persistence or analytics. The default range is the last seven days; explicit time fields are UTC. Lists use 50 rows per page, and summaries use the first page's cutoff. Refresh starts a new pagination sequence. Submission totals count stored rows and may change between requests due to commits or retention.

Source descriptors control the filters, list, detail, search, and summary operations. The detail renderer is selected by source kind. Unknown kinds use an inert JSON text disclosure. The browser fixtures include a second source with a different kind and no search or summaries. Adding a production source requires an authorized server adapter, not browser-supplied source configuration.

The Vite build fails if the browser imports SDK, PXE, contract, or unrelated front-core runtime modules. Production output has no fixture API, analytics, replay, or external hosting configuration. Real sign-in, report submission/persistence, performance targets, and rollout checks remain separate operational verification.
