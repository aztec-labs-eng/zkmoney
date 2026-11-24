import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { L2AddressOn } from "../../oxide/oxideIdentityGeneration"
import type { RegistrationPage } from "../registration/registrationFacts"

/**
 * A candidate's address on each retired rollup sign-in admits. A rollup of another Aztec generation
 * derives another address from the same keys, so that generation's bundle derives it.
 */
export function generationAddresses(page: RegistrationPage, publicKeyHex: string) {
  const { config, chain, platform } = page
  return (msk: Fr, l2Address: string): L2AddressOn =>
    async (rollupVersion) => {
      const nodeUrl = await retiredNodeOf(page, rollupVersion)
      if (!nodeUrl || !(await chain.nodeGenerations.isOther(nodeUrl))) return l2Address
      const rollup = config.sourceRollups?.find((r) => r.nodeUrl === nodeUrl)
      if (!rollup) return undefined
      const generation = await platform.generations.load(await chain.nodeGenerations.major(nodeUrl))
      return generation.accountAddress({
        secretKey: msk.toString(),
        publicKeyHex,
        network: config.network,
        contracts: rollup.contracts,
      })
    }
}

/** The configured node of a retired rollup, by rollup version. */
async function retiredNodeOf(
  { config, chain }: Pick<RegistrationPage, "config" | "chain">,
  rollupVersion: string,
) {
  const retired = (await chain.retiredRollupSources.read()).find(
    (tuple) => tuple.rollupVersion === rollupVersion,
  )
  return retired && config.sourceRollupNodes?.get(retired.portal.toLowerCase())
}
