import { defineConfig } from "vitest/config"

// The reader provisioner's suites: the iac script run as an operator runs it, through psql, and libpq's SCRAM logins.
// They need a psql client and a server with a trusted socket, which scripts/provisioner-suite.sh installs and starts in
// an isolated container of their own (ci-full).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/db/provision.pg.test.ts", "test/db/readerCredential.pg.test.ts"],
    globalSetup: ["test/support/globalSetup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
  },
})
