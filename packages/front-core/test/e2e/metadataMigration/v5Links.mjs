// Payment links of the pinned v5 wallet, made with that wallet's own built code, for a frozen v5
// source in a test. Prints, for each link, its escrow address and the creator's row as the v5 wallet
// stores it. The test funds each escrow, and the v5 bundle finds it from the row alone.
//
// Usage: node v5Links.mjs <built v5 wallet checkout> <v5 rollup version> <count>
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

// stdout carries only the JSON.
console.log = console.error

const [sourceArg, rollupVersion, count] = process.argv.slice(2)
const source = resolve(sourceArg)
const sdk = join(source, "packages/sdk")
const load = (path) => import(pathToFileURL(join(sdk, path)).href)
const require = createRequire(join(sdk, "package.json"))
const loadPackage = (name) => import(pathToFileURL(require.resolve(name)).href)

const { Fr } = await loadPackage("@aztec/aztec.js/fields")
const { getContractInstanceFromInstantiationParams } = await loadPackage("@aztec/stdlib/contract")
// The pinned v5 wallet names its packages `@obsidion/*`.
const { ContractService, DEFAULT_CONTRACTS } = await loadPackage("@obsidion/contracts")
const { derivePaylinkKeys } = await load("dist/services/paylink/paylinkKeys.js")
const { encodePaylinkInline } = await load("dist/services/paylink/paylinkInlineCodec.js")

const artifacts = new Map()
const contracts = ContractService.getInstance(
  {
    getArtifactCache: () => artifacts,
    setArtifactCache: (name, artifact) => void artifacts.set(name, artifact),
  },
  undefined,
  undefined,
  "sandbox",
  { source: "profile", config: { network: "sandbox", contracts: {} } },
)
const paylinkType = DEFAULT_CONTRACTS.paylinkDirect
const artifact = await contracts.getArtifactForContract(paylinkType)

const links = []
for (let i = 0; i < Number(count); i++) {
  const secret = Fr.random()
  const fallbackSecret = Fr.random()
  const keys = await derivePaylinkKeys({ secretKey: secret, fallbackSecret })
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: new Fr(0n),
    publicKeys: keys.publicKeys,
  })
  const params = {
    secret,
    paylinkType,
    fallbackKeyHash: keys.fallbackKeyHash,
    classId: instance.currentContractClassId,
    chainId: 31337,
    rollupVersion: Number(rollupVersion),
  }
  links.push({
    escrow: instance.address.toString(),
    row: {
      emailPaymentAction: "Pay To Email",
      flavor: "direct",
      paylink: `https://wallet.zk.money/link#${encodePaylinkInline(params)}`,
      fallbackSecret: fallbackSecret.toString(),
      txHash: `0x${(i + 1).toString(16).padStart(64, "0")}`,
    },
  })
}
process.stdout.write(JSON.stringify(links))
process.exit(0)
