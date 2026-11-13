/**
 * Where the sandbox's generated files live. Each service reads its own `.env.sandbox`, and
 * config-service serves the oxide manifest, so the files sit beside their readers.
 */
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const SANDBOX_ENV_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
export const REPO_ROOT = resolve(SANDBOX_ENV_ROOT, "../../..")
const BACKEND_DIR = resolve(REPO_ROOT, "packages/backend")

/**
 * A generated file's path: in the checkout, or at the same place under SANDBOX_STATE_ROOT when it is set, so a
 * deploy that is not the developer's sandbox (the E2E world's build) writes its own files and leaves the sandbox's be.
 */
export const generatedPath = (path: string) =>
  process.env.SANDBOX_STATE_ROOT
    ? resolve(process.env.SANDBOX_STATE_ROOT, relative(REPO_ROOT, path))
    : path

export const CONFIG_SERVICE_DIR = resolve(BACKEND_DIR, "config-service")
export const SANDBOX_MANIFEST_PATH = generatedPath(
  resolve(CONFIG_SERVICE_DIR, "generated/oxide/sandbox.json"),
)
/**
 * The investing assets a deploy placed, as the profile's `portals.invest` names them: beside the
 * manifest it wrote, where the profile generator reads them.
 */
export const investPathOf = (manifestPath: string) =>
  resolve(dirname(manifestPath), "sandbox.invest.json")
export const SANDBOX_HISTORIC_MANIFEST_PATH = generatedPath(
  resolve(CONFIG_SERVICE_DIR, "generated/oxide/sandbox.historic.json"),
)

/** The sandbox operator env: `sandbox-up.sh` generates ADMIN_SECRET_KEY here. */
export const OPERATOR_ENV_PATH = generatedPath(resolve(SANDBOX_ENV_ROOT, ".env"))

/** The vaults the sandbox deploys, a seed file. */
export const SANDBOX_HOLDINGS_PATH = resolve(SANDBOX_ENV_ROOT, "holdings.json")

/** Etherplan's state of the oxide features the sandbox applies, per chain. */
export const ETHERPLAN_STATE_DIR = generatedPath(resolve(SANDBOX_ENV_ROOT, ".etherplan"))

/** The `holdings` commands' accounts: keys, PXE stores and engine databases. */
export const HOLDINGS_STATE_DIR = generatedPath(resolve(SANDBOX_ENV_ROOT, ".holdings"))

export const ACCOUNT_SERVICE_ENV_PATH = generatedPath(
  resolve(BACKEND_DIR, "account-service/.env.sandbox"),
)
export const RELAYER_DIR = resolve(SANDBOX_ENV_ROOT, "oxide-relayer")
export const RELAYER_ENV_PATH = generatedPath(resolve(RELAYER_DIR, ".env.sandbox"))
export const RESOLVER_ENV_PATH = generatedPath(
  resolve(SANDBOX_ENV_ROOT, "resolver-service/.env.sandbox"),
)
export const MOCK_TEE_ENV_PATH = generatedPath(
  resolve(SANDBOX_ENV_ROOT, "mock-oxide-tee/.env.sandbox"),
)

const SANDBOX_DEPLOY_STATE_DIR = generatedPath(
  resolve(SANDBOX_ENV_ROOT, "../l2-contracts-deployer/.deploy-state/sandbox"),
)
/** The contracts envelope the sandbox deploy writes, beside the deployer's own sandbox state. */
export const SANDBOX_ENVELOPE_PATH = resolve(SANDBOX_DEPLOY_STATE_DIR, "manifest-slice.json")
/** The deployer's resume state, pending bridge claims included. */
export const SANDBOX_DEPLOY_STATE_PATH = resolve(SANDBOX_DEPLOY_STATE_DIR, "state.json")
export const RESTART_SERVICES_SCRIPT = resolve(
  SANDBOX_ENV_ROOT,
  "scripts/dev-env/restart-services-sandbox.sh",
)
