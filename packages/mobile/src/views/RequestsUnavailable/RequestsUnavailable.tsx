import copy from "@obsidion/wallet-features/requests/RequestsUnavailableNotice/RequestsUnavailableNotice.copy"
import { Callout } from "@obsidion/mobile-ds"

/**
 * Says the requests sent to the account are hidden because its contacts could not be read, as the
 * web's notice. The engine page reads them again only when it next loads, so it has no button.
 */
export const RequestsUnavailable = () => <Callout tone="neutral" title={copy.unavailable} compact />
