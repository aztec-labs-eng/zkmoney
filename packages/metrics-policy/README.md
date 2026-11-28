# `@obsidion/metrics-policy`

Private build and deployment policy for analytics environment separation across the web wallet and launch campaign. It selects and stamps the intended analytics target, rejects artifacts built for another deployment slot, and audits the live proxy, database, ingest-key and PostHog configuration. The same audit checks that a tier's Sentry DSN for error reports is a US-region one.

This package does not own browser event emitters, API routes, persistence or PostHog forwarding. Those remain with the product or service that executes them.
