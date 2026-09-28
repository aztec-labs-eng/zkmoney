// Recovery op: deploy the resolver-service's L2 broadcast account on an already-deployed sandbox.
// Fresh deploys run this inside oxide:sandbox:deploy; use this when the SIPA broadcaster reports
// "resolver L2 account ... is not deployed" on a sandbox whose oxide stack is otherwise live.
import { ensureResolverL2AccountDeployed } from "./deploySandboxOxide.js"

ensureResolverL2AccountDeployed(process.env.AZTEC_NODE_URL || "http://localhost:8080")
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
