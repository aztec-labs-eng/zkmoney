// Terminal diagnostics via the debug package; silent unless enabled:
//   DEBUG=zkmoney pnpm dev
import createDebug from "debug"

export const debugLog = createDebug("zkmoney")
