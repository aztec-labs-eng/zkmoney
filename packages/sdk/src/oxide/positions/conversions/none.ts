import type { ConversionAdapter } from "../vaultConversion.js"

/** A vault whose asset is Main's token. */
export const noConversion: ConversionAdapter = {
  kind: "None",
  bind: async () => ({
    steps: { in: [], out: [] },
    quote: async (_direction, amount) => ({ out: amount, fee: 0n }),
  }),
}
