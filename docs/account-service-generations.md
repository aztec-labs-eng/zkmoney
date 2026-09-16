# Separate account service generations

A new staging registry uses a separate account API and database schema. Set `ACCOUNT_DATABASE_SCHEMA` to an `account_` name with lowercase letters, digits and underscores. Leave this setting absent for the existing API. Each generation shares the database server and database credentials. The schema separates application records; it is not a database authorization boundary.

Both application pools set the schema when each connection opens. They do not add `public` to the search path. The service rejects `DATABASE_URL` connection options in generation mode because those options can replace the search path. At startup, both pools must resolve the expected schema.

The generation migration command holds a session lock and records each migration checksum. Each migration and its journal entry run in one transaction. A failed migration rolls back and can be retried. A changed checksum stops the command. Existing tables without a migration journal stop adoption. Historical migration 009 uses a normal index build in this path; other concurrent index migrations need an explicit execution policy. Migrations and seeds use the generation schema. Existing API records remain in their original schema.

A generation API requires `CONFIG_PROFILE_SHA256` and `CONFIG_VERSION`. The profile loader verifies the exact response bytes before it parses the document. A checksum mismatch is a fatal profile error. The existing response deadline also covers the body read. The selected profile version determines which Oxide manifest entry the API resolves.

The generation API reports its profile ID, checksum, version, schema, chain ID, registry, registration controller and account factory in `/health`. The checksum pins the profile bytes. The separate manifest fetch can change the resolved contract addresses, so deployment verification must compare those addresses too. ECS task and image verification remains part of deployment activation.
