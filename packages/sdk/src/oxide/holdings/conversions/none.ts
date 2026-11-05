import { atPar, type ConversionAdapter } from "../conversion.js"

/** A vault whose asset is Main's token. */
export const noConversion: ConversionAdapter = {
  kind: "None",
  bind: async () => ({ steps: () => [], quote: atPar }),
}
