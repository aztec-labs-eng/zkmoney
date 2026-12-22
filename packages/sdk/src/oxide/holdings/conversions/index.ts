import { conversionAdapters } from "../conversion.js"
import { daiUsdsConversion } from "./daiUsds.js"
import { noConversion } from "./none.js"
import { psmConversion } from "./psm.js"

export { daiUsdsConversion, noConversion, psmConversion }

export const CONVERSION_ADAPTERS = conversionAdapters(noConversion, daiUsdsConversion, psmConversion)
