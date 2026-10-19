import { createPublicClient, http, encodeFunctionData, decodeAbiParameters, namehash, stringToBytes, toHex } from "viem"
import { mainnet } from "viem/chains"
const resolver = "0x3e9BcF7cCA4b94885aBEB9Bbf0005aA99DC6307F"
const client = createPublicClient({ chain: mainnet, transport: http("https://ethereum-rpc.publicnode.com") })
const dnsEncode = (name) => { const parts=[]; for (const l of name.split(".")) { const b=stringToBytes(l); parts.push(b.length, ...b) } parts.push(0); return toHex(new Uint8Array(parts)) }
const resolverAbi = [{ type:"function", name:"resolve", stateMutability:"view", inputs:[{name:"name",type:"bytes"},{name:"data",type:"bytes"}], outputs:[{type:"bytes"}] }]
const addrAbi = [{ type:"function", name:"addr", stateMutability:"view", inputs:[{name:"node",type:"bytes32"}], outputs:[{type:"address"}] }]
for (const tag of process.argv.slice(2)) {
  const name = `${tag}.zk.money`
  const t0 = Date.now()
  try {
    const out = await client.readContract({ address: resolver, abi: resolverAbi, functionName: "resolve", args: [dnsEncode(name), encodeFunctionData({ abi: addrAbi, functionName: "addr", args: [namehash(name)] })] })
    const [addr] = decodeAbiParameters([{ type: "address" }], out)
    console.log(name, "->", addr, `${Date.now()-t0}ms`)
  } catch (e) { console.log(name, "ERROR", (e.shortMessage||e.message).split("\n").slice(0,6).join(" | ").slice(0,600), "| data:", e.cause?.data ?? e.cause?.cause?.data ?? e.data, `${Date.now()-t0}ms`) }
}
