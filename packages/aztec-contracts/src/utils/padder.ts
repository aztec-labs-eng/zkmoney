import { Fr } from "@aztec/aztec.js/fields"
import { MAX_INSTALL_KEYS_LEN, MAX_WITNESS_LEN } from "./constants.js"
import { assert } from "ts-essentials"

export type Witness = (Fr | number)[]

export function padWitness(witness: Witness): Witness {
  console.log("[padWitness] ═══════════════════════════════════════════")
  console.log("[padWitness] Input witness length:", witness.length)
  
  // Check for undefined values in the witness
  for (let i = 0; i < witness.length; i++) {
    const val = witness[i]
    if (val === undefined) {
      console.error("[padWitness] UNDEFINED value at index:", i)
    } else if (val === null) {
      console.error("[padWitness] NULL value at index:", i)
    }
  }
  
  if (witness.length < MAX_WITNESS_LEN) {
    console.log("[padWitness] Padding from", witness.length, "to", MAX_WITNESS_LEN)
    witness = [...witness, ...new Array<Fr>(MAX_WITNESS_LEN - witness.length).fill(Fr.ZERO)]
  }
  
  console.log("[padWitness] Final witness length:", witness.length)
  console.log("[padWitness] ═══════════════════════════════════════════")
  return witness
}

export function padDeploymentArgs(args: Buffer | Fr[]): Fr[] {
  // console.log("padDeploymentArgs...")
  if (!args) {
    console.error("args is undefined or null")
    return new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)
  }

  let fieldArray: Fr[]
  if (Buffer.isBuffer(args) || (args as any).type === "Buffer") {
    const bufferData = Buffer.isBuffer(args) ? args : Buffer.from((args as any).data)
    fieldArray = Array.from(bufferData).map((arg) => new Fr(BigInt(arg)))
  } else {
    fieldArray = args as Fr[]
  }

  if (!Array.isArray(fieldArray) || fieldArray.length === 0) {
    return new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)
  }

  const argsLength = fieldArray.length
  assert(
    argsLength <= MAX_INSTALL_KEYS_LEN,
    `Length ${argsLength} exceeds MAX_INSTALL_KEYS_LEN (${MAX_INSTALL_KEYS_LEN})`,
  )

  fieldArray = padFrArray(fieldArray, MAX_WITNESS_LEN)
  return fieldArray
}

export function padFrArray(array: Fr[], len: number) {
  return [...array, ...new Array<Fr>(len - array.length).fill(Fr.ZERO)]
}

export function padArray(array: any[], len: number, value: any) {
  return [...array, ...new Array<any>(len - array.length).fill(value)]
}
