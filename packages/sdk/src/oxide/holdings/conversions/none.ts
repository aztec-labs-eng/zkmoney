import { atPar } from "../conversion.js"
import type { ConversionAdapter } from "../conversion.js"

export const noConversion: ConversionAdapter = {
  kind: "None",
  bind: async () => ({ steps: () => [], quote: atPar }),
}
