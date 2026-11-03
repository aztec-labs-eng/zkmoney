/**
 * Where the sandbox's generated files live. Each service reads its own `.env.sandbox`, and
 * config-service serves the oxide manifest, so the files sit beside their readers.
 */
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const SANDBOX_ENV_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
export const REPO_ROOT = resolve(SANDBOX_ENV_ROOT, "../../..")
const BACKEND_DIR = resolve(REPO_ROOT, "packages/backend")

export const CONFIG_SERVICE_DIR = resolve(BACKEND_DIR, "config-service")
export const SANDBOX_MANIFEST_PATH = resolve(CONFIG_SERVICE_DIR, "generated/oxide/sandbox.json")
export const SANDBOX_HISTORIC_MANIFEST_PATH = resolve(
  CONFIG_SERVICE_DIR,
  "generated/oxide/sandbox.historic.json",
)

/** The sandbox's vault positions, which the deploy and the profile both read. */
export const SANDBOX_VAULTS_PATH = resolve(SANDBOX_ENV_ROOT, "vaults.json")

/** The sandbox operator env: `sandbox-up.sh` generates ADMIN_SECRET_KEY here. */
export const OPERATOR_ENV_PATH = resolve(SANDBOX_ENV_ROOT, ".env")

export const ACCOUNT_SERVICE_ENV_PATH = resolve(BACKEND_DIR, "account-service/.env.sandbox")
export const RELAYER_DIR = resolve(SANDBOX_ENV_ROOT, "oxide-relayer")
export const RELAYER_ENV_PATH = resolve(RELAYER_DIR, ".env.sandbox")
export const RESOLVER_ENV_PATH = resolve(SANDBOX_ENV_ROOT, "resolver-service/.env.sandbox")
export const MOCK_TEE_ENV_PATH = resolve(SANDBOX_ENV_ROOT, "mock-oxide-tee/.env.sandbox")

const SANDBOX_DEPLOY_STATE_DIR = resolve(
  SANDBOX_ENV_ROOT,
  "../l2-contracts-deployer/.deploy-state/sandbox",
)
/** The contracts envelope the sandbox deploy writes, beside the deployer's own sandbox state. */
export const SANDBOX_ENVELOPE_PATH = resolve(SANDBOX_DEPLOY_STATE_DIR, "manifest-slice.json")
/** The deployer's resume state, pending bridge claims included. */
export const SANDBOX_DEPLOY_STATE_PATH = resolve(SANDBOX_DEPLOY_STATE_DIR, "state.json")
export const RESTART_SERVICES_SCRIPT = resolve(
  SANDBOX_ENV_ROOT,
  "scripts/dev-env/restart-services-sandbox.sh",
)
