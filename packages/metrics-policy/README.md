# `@obsidion/metrics-policy`

Private build and deployment policy for analytics environment separation across the web wallet and launch campaign. It selects and stamps the intended analytics target, rejects artifacts built for another deployment slot, and audits the live proxy, database, ingest-key and PostHog configuration. `repair-routes.mjs` adds missing wallet paths to a tier's stored usage proxy route; see [Usage proxy routes](../../docs/analytics/environments.md#usage-proxy-routes).

This package does not own browser event emitters, API routes, persistence or PostHog forwarding. Those remain with the product or service that executes them.
