// The dev entry's first import, so .env reaches process.env before the rest of the API graph
// evaluates. lib/eligibility/anchor.ts resolves the trust anchor as it evaluates and the client is
// pinned to the same value, so an unfilled read would serve one root and verify against another.
// A variable already set wins, which is how vite.config.ts's choice of list survives this.

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}
