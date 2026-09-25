import {
  createPasskeyTelemetry,
  lastPasskeyEnvironment,
  providerSlugFor,
} from "@obsidion/passkey-web"
import { ping } from "./metrics"
import { PASSKEY_ENVIRONMENT_KEY } from "./passkeyEnvironmentKey"

/**
 * The page's one passkey tracker: every passkey step of the reserve flow ends in at most one
 * identifier-free `passkey_ceremony` ping (README "Analytics and consent").
 */
export const passkeyTelemetry = createPasskeyTelemetry({
  send: (props) => ping("passkey_ceremony", props),
  fallbackProvider: () => providerSlugFor(lastPasskeyEnvironment(PASSKEY_ENVIRONMENT_KEY)?.aaguid),
})
