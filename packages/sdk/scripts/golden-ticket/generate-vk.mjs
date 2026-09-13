// Compile the golden ticket circuit, write its UltraHonk verification key beside the circuit
// (target/vk/vk) and pin it as GOLDEN_TICKET_VK_BASE64 in @obsidion/core, the way zkJWT's is.
import { execSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../../../..")
const circuitDir = resolve(root, "packages/contracts/circuits/golden_ticket")
const compiled = resolve(circuitDir, "target/golden_ticket.json")
const canonical = resolve(
  root,
  "packages/contracts/src/artifacts/target/golden_ticket/golden_ticket.json",
)
const vkPath = resolve(circuitDir, "target/vk/vk")
const constants = resolve(root, "packages/core/src/constants/index.ts")

execSync(`${process.env.NARGO ?? "aztec-nargo"} compile`, { cwd: circuitDir, stdio: "inherit" })
mkdirSync(dirname(canonical), { recursive: true })
copyFileSync(compiled, canonical)

const { bytecode } = JSON.parse(readFileSync(compiled, "utf-8"))
const api = await Barretenberg.new({})
try {
  const vk = await new UltraHonkBackend(bytecode, api).getVerificationKey()
  mkdirSync(dirname(vkPath), { recursive: true })
  writeFileSync(vkPath, vk)
  const b64 = Buffer.from(vk).toString("base64")
  const src = readFileSync(constants, "utf-8")
  const next = src.replace(
    /\/\/ GOLDEN_TICKET_VK_BASE64_START\n[\s\S]*?\/\/ GOLDEN_TICKET_VK_BASE64_END/,
    `// GOLDEN_TICKET_VK_BASE64_START\nexport const GOLDEN_TICKET_VK_BASE64 =\n  "${b64}"\n// GOLDEN_TICKET_VK_BASE64_END`,
  )
  if (next === src) throw new Error("GOLDEN_TICKET_VK_BASE64 markers not found in core constants")
  writeFileSync(constants, next)
  console.log(`vk: ${vk.length} bytes → ${vkPath}; pinned in @obsidion/core`)
} finally {
  await api.destroy()
}
