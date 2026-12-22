import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const SANDBOX_ENV_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
export const REPO_ROOT = resolve(SANDBOX_ENV_ROOT, "../../..")
const BACKEND_DIR = resolve(REPO_ROOT, "packages/backend")

export const generatedPath = (path: string) =>
  process.env.SANDBOX_STATE_ROOT
    ? resolve(process.env.SANDBOX_STATE_ROOT, relative(REPO_ROOT, path))
    : path

export const CONFIG_SERVICE_DIR = resolve(BACKEND_DIR, "config-service")
export const SANDBOX_MANIFEST_PATH = generatedPath(
  resolve(CONFIG_SERVICE_DIR, "generated/oxide/sandbox.json"),
)
export const SANDBOX_HISTORIC_MANIFEST_PATH = generatedPath(
  resolve(CONFIG_SERVICE_DIR, "generated/oxide/sandbox.historic.json"),
)

export const OPERATOR_ENV_PATH = generatedPath(resolve(SANDBOX_ENV_ROOT, ".env"))

export const SANDBOX_HOLDINGS_PATH = resolve(SANDBOX_ENV_ROOT, "holdings.json")

export const ETHERPLAN_STATE_DIR = generatedPath(resolve(SANDBOX_ENV_ROOT, ".etherplan"))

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
export const SANDBOX_ENVELOPE_PATH = resolve(SANDBOX_DEPLOY_STATE_DIR, "manifest-slice.json")
export const SANDBOX_DEPLOY_STATE_PATH = resolve(SANDBOX_DEPLOY_STATE_DIR, "state.json")
export const RESTART_SERVICES_SCRIPT = resolve(
  SANDBOX_ENV_ROOT,
  "scripts/dev-env/restart-services-sandbox.sh",
)
