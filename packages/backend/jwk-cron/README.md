# jwk-cron

Republishes Apple's and Google's current JWK sets into the `OidcKeyRegistry`
contract, so email-paylink claims can verify a zkJWT against keys the issuer
still serves. Clients read that contract directly — this package serves no HTTP.

Fees are paid by the PasswordFPC, never the drainable SponsorFPC.

## Run

```bash
pnpm install
ONE_SHOT=true pnpm start   # one sync, then exit — how the deployed task runs
pnpm start                 # long-lived: sync at boot, then hourly
```

Needs `ADMIN_SECRET_KEY`, `FPC_PASSWORD`, `DATABASE_URL` and `ADDRESS_REGISTRY_URL`.
On a deployed tier those come from SSM; locally, from `.env`. `NETWORK=sandbox`
exits immediately — `deploy.ts` seeds the contract's AUDs and JWKs at deploy time,
so a sandbox has no sync to do.

## Schema

`pnpm db:migrate` applies `scripts/init-schema.sql` (idempotent). The deployed
tiers run it through this container; the SSM bundle and the Postgres database
are both still named `email-registry`.

## Tests

`pnpm test` — Vitest spins its own throwaway Postgres on port 5435.
