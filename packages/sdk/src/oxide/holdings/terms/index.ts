import { termsAdapters } from "../terms.js"
import { erc4626Terms } from "./erc4626.js"
import { noTerms } from "./none.js"

export { erc4626Terms, noTerms }

/** Every terms kind the sdk routes. A kind is added here and in its own module. */
export const TERMS_ADAPTERS = termsAdapters(erc4626Terms, noTerms)
