// @vitest-environment node
/**
 * The browser prover hand-builds the circuit's ABI InputMap (limb names, hex widths, struct
 * shapes), and a wrong one is invisible until a real proof is attempted. Executing the actual
 * circuit with that map pins two things at once: the encoding is accepted, and the derivation the
 * circuit performs matches what `SipaSelfResolver` computed in TS — the equality the FPC relies on
 * when it recomputes `recipient_hash` from the broadcast arguments.
 *
 * Runs the ACVM/noirc_abi NODE builds; the prover itself uses the `web/` twins of the same WASM.
 */
import { describe, expect, it } from "vitest"
import { abiDecode, abiEncode } from "@aztec/noir-noirc_abi"
import { executeCircuitWithReturnWitness } from "@aztec/noir-acvm_js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { secp256k1 } from "@noble/curves/secp256k1"
import { SipaSelfResolver } from "@obsidion/sdk"
import {
  getSipaResolutionCircuit,
  sipaResolutionInputMap,
} from "../src/features/deposit/sipaResolutionProver"

const USER_PRIVATE_KEY =
  0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn % secp256k1.CURVE.n
const USER_L2 = AztecAddress.fromStringUnsafe(
  "0x0ead00000000000000000000000000000000000000000000000000000000bee0",
)
const DAY = 20662
const NONCE = 4242

function resolverPublicKey() {
  const point = secp256k1.ProjectivePoint.BASE.multiply(99887766554433221100n).toAffine()
  return { x: point.x, y: point.y }
}

describe("sipa_user_resolution input encoding", () => {
  it("executes the circuit and reproduces SipaSelfResolver's derivation", async () => {
    const resolverPub = resolverPublicKey()
    const selfResolver = new SipaSelfResolver(USER_PRIVATE_KEY, resolverPub)
    const expected = await selfResolver.resolve(USER_L2, DAY, NONCE)

    const inputs = {
      day: DAY,
      nonce: NONCE,
      userPrivateKey: USER_PRIVATE_KEY,
      userPublicKey: selfResolver.userPublicKey,
      resolverPublicKey: resolverPub,
      userL2Address: USER_L2,
    }
    // Throws on an unknown/mistyped parameter, and the circuit itself asserts
    // `G * user_private_key == user_public_key`, so reaching a witness at all is a real check.
    const circuit = await getSipaResolutionCircuit()
    const witnessMap = abiEncode(circuit.abi as never, sipaResolutionInputMap(inputs) as never)
    const { solvedWitness } = await executeCircuitWithReturnWitness(
      Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0)),
      witnessMap,
      () => {
        throw new Error("sipa_user_resolution has no oracles")
      },
    )

    const publics = (abiDecode(circuit.abi as never, solvedWitness) as any).return_value
    expect(BigInt(publics.recipient_hash)).toBe(expected.recipientHash.toBigInt())
    expect(BigInt(publics.recovery_address.inner ?? publics.recovery_address)).toBe(
      BigInt(expected.recoveryAddress.toString()),
    )
  }, 120_000)
})
