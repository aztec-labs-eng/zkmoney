// Labs v6's embedded wallet in the app's Hermes against a local network: deploy a token, mint 333
// to alice privately, send 33 to bob privately, read both balances.
import { useState } from "react"
import { Button, ScrollView, Switch, Text, View } from "react-native"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { TokenContract } from "@aztec-labs/noir-contracts.js/Token"
import { EmbeddedWallet } from "@aztec-labs/wallets/embedded"
import { registerInitialLocalNetworkAccountsInWallet } from "@aztec-labs/wallets/testing"

const NODE_URL = process.env.EXPO_PUBLIC_NODE_URL ?? "http://localhost:8080"

async function run(proverEnabled: boolean, step: (line: string) => void) {
  const start = Date.now()
  const log = (what: string) => step(`[${((Date.now() - start) / 1000).toFixed(1)}s] ${what}`)

  const node = createAztecNodeClient(NODE_URL)
  const info = await node.getNodeInfo()
  log(`node ${info.nodeVersion}, prover ${proverEnabled}`)

  const wallet = await EmbeddedWallet.create(node, { pxeConfig: { proverEnabled } })
  log("wallet created")

  const [alice, bob] = await registerInitialLocalNetworkAccountsInWallet(wallet)
  log(`accounts alice ${alice.toString().slice(0, 10)} bob ${bob.toString().slice(0, 10)}`)

  const { contract: token } = await TokenContract.deploy(wallet, alice, "TokenName", "TKN", 18).send({
    from: alice,
  })
  log(`token deployed at ${token.address.toString().slice(0, 10)}`)

  await token.methods.mint_to_private(alice, 333n).send({ from: alice })
  log("minted 333 to alice")

  await token.methods.transfer(bob, 33n).send({ from: alice })
  log("sent 33 to bob")

  const { result: a } = await token.methods.balance_of_private(alice).simulate({ from: alice })
  const { result: b } = await token.methods.balance_of_private(bob).simulate({ from: bob })
  log(`balances alice ${a} bob ${b}`)
  if (a !== 300n || b !== 33n) throw new Error(`expected 300 and 33, got ${a} and ${b}`)

  await wallet.stop()
  log("PASS")
}

export default function TokenSmoke() {
  const [prover, setProver] = useState(false)
  const [running, setRunning] = useState(false)
  const [lines, setLines] = useState<string[]>([])
  const step = (line: string) => {
    console.log(`[smoke] ${line}`)
    setLines((all) => [...all, line])
  }

  const start = () => {
    setRunning(true)
    setLines([])
    run(prover, step)
      .catch((e: unknown) => step(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`))
      .finally(() => setRunning(false))
  }

  return (
    <View style={{ flex: 1, paddingTop: 70, paddingHorizontal: 16, backgroundColor: "#fff" }}>
      <Text style={{ fontSize: 18, fontWeight: "600" }}>Aztec RN smoke</Text>
      <Text selectable>{NODE_URL}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 12 }}>
        <Text>Prover</Text>
        <Switch value={prover} onValueChange={setProver} disabled={running} />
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
