// Labs v6's embedded wallet in the app's Hermes against staging, with real proofs: two fresh
// accounts, a token deploy, a private mint of 333 to alice and a private send of 33 to bob, every
// fee paid by staging's sponsor FPC.
import { useState } from "react"
import { Button, ScrollView, Text, View } from "react-native"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { Fq, Fr } from "@aztec-labs/foundation/curves/bn254"
import { defaultFetch } from "@aztec-labs/foundation/json-rpc/client"
import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"
import { FunctionCall, FunctionSelector, FunctionType, loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { EmbeddedWallet } from "@aztec-labs/wallets/embedded"
import sponsorFpcJson from "./sponsor_fpc.json"

const NODE_URL = process.env.EXPO_PUBLIC_NODE_URL ?? "https://testnet-v6.rpc2.aztec-labs.com"
const NODE_API_KEY = process.env.EXPO_PUBLIC_NODE_API_KEY
// staging-v6 profile, contracts.sponsorFPC
const SPONSOR_FPC = AztecAddress.fromStringUnsafe(
  process.env.EXPO_PUBLIC_SPONSOR_FPC ??
    "0x047c55a0a621e043a92c126ea905181cf6dfef6a9bfde69d7348b27a9ff81165",
)
const WAIT = { wait: { timeout: 900 } }

// Obsidion's SponsorFPC pays for any tx and ignores max_fee.
const sponsored: FeePaymentMethod = {
  getAsset: () => Promise.reject(new Error("the sponsor FPC takes no asset")),
  getFeePayer: () => Promise.resolve(SPONSOR_FPC),
  getGasSettings: () => undefined,
  getExecutionPayload: async () =>
    new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_private",
          to: SPONSOR_FPC,
          selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
          type: FunctionType.PRIVATE,
          isStatic: false,
          hideMsgSender: false,
          args: [new Fr(0), Fr.random()],
        }),
      ],
      [],
      [],
      [],
      SPONSOR_FPC,
    ),
}

async function run(step: (line: string) => void) {
  const start = Date.now()
  const log = (what: string) => step(`[${((Date.now() - start) / 1000).toFixed(1)}s] ${what}`)

  const fetch: typeof defaultFetch | undefined = NODE_API_KEY
    ? (host, body, headers = {}, noRetry = false) =>
        defaultFetch(host, body, { ...headers, "x-api-key": NODE_API_KEY }, noRetry)
    : undefined
  const node = createAztecNodeClient(NODE_URL, { fetch })
  const info = await node.getNodeInfo()
  log(`node ${info.nodeVersion}, rollup ${info.rollupVersion}`)

  const wallet = await EmbeddedWallet.create(node, { pxeConfig: { proverEnabled: true } })
  log("wallet created")

  const fpc = await node.getContract(SPONSOR_FPC)
  if (!fpc) throw new Error(`no sponsor FPC at ${SPONSOR_FPC}`)
  await wallet.registerContract(fpc, loadContractArtifact(sponsorFpcJson as never))
  log("sponsor FPC registered")

  const account = () => wallet.createSchnorrInitializerlessAccount(Fr.random(), Fr.random(), Fq.random())
  const alice = (await account()).address
  const bob = (await account()).address
  log(`accounts alice ${alice.toString().slice(0, 10)} bob ${bob.toString().slice(0, 10)}`)

  const fee = { paymentMethod: sponsored }
  const { contract: token } = await TokenContract.deploy(wallet, alice, "TokenName", "TKN", 18).send({
    from: alice,
    fee,
    ...WAIT,
  })
  log(`token deployed at ${token.address.toString().slice(0, 10)}`)

  await token.methods.mint_to_private(alice, 333n).send({ from: alice, fee, ...WAIT })
  log("minted 333 to alice")

  await token.methods.transfer(bob, 33n).send({ from: alice, fee, ...WAIT })
  log("sent 33 to bob")

  const { result: a } = await token.methods.balance_of_private(alice).simulate({ from: alice })
  const { result: b } = await token.methods.balance_of_private(bob).simulate({ from: bob })
  log(`balances alice ${a} bob ${b}`)
  if (a !== 300n || b !== 33n) throw new Error(`expected 300 and 33, got ${a} and ${b}`)

  await wallet.stop()
  log("PASS")
}

export default function TokenSmoke() {
  const [running, setRunning] = useState(false)
  const [lines, setLines] = useState<string[]>([])
  const step = (line: string) => {
    console.log(`[smoke] ${line}`)
    setLines((all) => [...all, line])
  }

  const start = () => {
    setRunning(true)
    setLines([])
    run(step)
      .catch((e: unknown) => step(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`))
      .finally(() => setRunning(false))
  }

  return (
    <View style={{ flex: 1, paddingTop: 70, paddingHorizontal: 16, backgroundColor: "#fff" }}>
      <Text style={{ fontSize: 18, fontWeight: "600" }}>Aztec RN smoke (staging, prover on)</Text>
      <Text selectable>{NODE_URL}</Text>
      <Text>{NODE_API_KEY ? "node key set" : "no node key"}</Text>
      <View style={{ marginVertical: 12 }}>
        <Button title={running ? "Running…" : "Run token test"} onPress={start} disabled={running} />
      </View>
      <ScrollView>
        {lines.map((line, i) => (
          <Text key={i} selectable style={{ fontFamily: "Menlo", fontSize: 11, marginBottom: 4 }}>
            {line}
          </Text>
        ))}
      </ScrollView>
    </View>
  )
}
