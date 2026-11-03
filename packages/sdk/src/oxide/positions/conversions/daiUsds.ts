import { SkyConverterAdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { requireAdapter, type ConversionAdapter } from "../vaultConversion.js"

/** A USDS vault from Main's DAI, through Sky's converter, which swaps them 1:1 without a fee. */
export const daiUsdsConversion: ConversionAdapter = {
  kind: "DaiUsds",
  async bind(client, feature, chainId) {
    const address = requireAdapter(feature, "skyConverter")
    const read = (functionName: "DAI" | "USDS") =>
      client.readContract({ address, abi: SkyConverterAdapterAbi, functionName })
    const [dai, usds] = await Promise.all([read("DAI"), read("USDS")])
    const { skyConverter } = adapters({
      chainId,
      configs: { skyConverter: { address, dai, usds } },
    })
    return {
      steps: { in: [skyConverter.daiToUsds()], out: [skyConverter.usdsToDai()] },
      quote: async (_direction, amount) => ({ out: amount, fee: 0n }),
    }
  },
}
