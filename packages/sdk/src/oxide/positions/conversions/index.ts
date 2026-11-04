import { vaultConversions } from "../vaultConversion.js"
import { curveConversion } from "./curve.js"
import { daiUsdsConversion } from "./daiUsds.js"
import { noConversion } from "./none.js"
import { psmConversion } from "./psm.js"

export { curveConversion, daiUsdsConversion, noConversion, psmConversion }

/** Every conversion the sdk routes. A conversion is added here and in its own module. */
export const VAULT_CONVERSIONS = vaultConversions(
  noConversion,
  daiUsdsConversion,
  psmConversion,
  curveConversion,
)
