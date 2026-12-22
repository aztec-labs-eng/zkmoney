import { termsAdapters } from "../terms.js"
import { erc4626Terms } from "./erc4626.js"

export { erc4626Terms }

export const TERMS_ADAPTERS = termsAdapters(erc4626Terms)
