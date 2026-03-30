import { NativeModules, Platform } from "react-native"

const { NoirModule: Noir } = NativeModules

export interface PackagedCircuit {
  abi: {
    parameters: Parameter[]
  }
  size?: number
  [key: string]: any
}

export interface Parameter {
  name: string
  type: ParameterType
  visibility: "private" | "public"
}

export interface ParameterType {
  kind: "field" | "array" | "string" | "struct" | "integer" | "boolean"
  length?: number
  type?: ParameterType
  fields?: Parameter[]
}

// Proof queue to prevent concurrent proof generation
let proofQueue: Promise<void> = Promise.resolve()

const enqueueProof = <T,>(task: () => Promise<T>): Promise<T> => {
  const run = proofQueue.then(() => task())
  proofQueue = run.then(
    () => {},
    () => {},
  )
  return run
}

function base64ToHex(base64: string): string {
  const raw = atob(base64)
  let hex = ""
  for (let i = 0; i < raw.length; i++) {
    hex += raw.charCodeAt(i).toString(16).padStart(2, "0")
  }
  return hex
}

/**
 * Load the SRS from resources into internal storage.
 * Only needed for Android.
 */
export async function prepareSrs() {
  if (Platform.OS === "android") {
    await Noir.prepareSrs()
  }
}

/**
 * Deserialize a circuit from the JSON manifest and setup the SRS.
 * @param circuit The packaged circuit manifest
 * @param lowMemoryMode Whether to use low memory mode
 * @returns The circuit ID
 */
export async function setupCircuit(circuit: PackagedCircuit, lowMemoryMode: boolean = false): Promise<string> {
  const { circuitId } = await enqueueProof<{ circuitId: string }>(() =>
    Noir.setupCircuit(
      JSON.stringify(circuit),
      Math.max(500000, circuit.size ?? 1000000),
      lowMemoryMode,
    ),
  )
  return circuitId as string
}

function computeInputArraySize(type: ParameterType): number {
  let count = 0
  if (type.type && type.type.kind === "array") {
    count += (type.length || 0) * computeInputArraySize(type.type)
  } else {
    count += type.length || 0
  }
  return count
}

function computePublicInputsSize(params: Parameter[]): number {
  let fieldCount = 0
  for (let param of params) {
    if (param.visibility === "private") {
      continue
    }
    if (param.type.kind === "array") {
      fieldCount += computeInputArraySize(param.type)
    } else if (param.type.kind === "string") {
      fieldCount += param.type.length || 0
    } else if (param.type.kind === "struct") {
      fieldCount += computePublicInputsSize(param.type.fields!)
    } else {
      fieldCount += 1
    }
  }
  return fieldCount
}

function getLastIndexOfPublicInputs(circuit: PackagedCircuit): number {
  return 64 * 3 + 8 + computePublicInputsSize(circuit.abi.parameters) * 64
}

/**
 * Extract the public inputs from the proof.
 * WARNING: Not guaranteed to work with Honk proofs for now.
 */
export function extractRawPublicInputs(
  circuit: PackagedCircuit,
  proofWithPublicInputs: string,
): string {
  const lastIndex = getLastIndexOfPublicInputs(circuit)
  return proofWithPublicInputs.slice(64 * 3 + 8, lastIndex)
}

/**
 * Extract the proof from the proof including public inputs.
 * WARNING: Not guaranteed to work with Honk proofs for now.
 */
export function extractProof(circuit: PackagedCircuit, proofWithPublicInputs: string): string {
  const lastIndex = getLastIndexOfPublicInputs(circuit)
  return proofWithPublicInputs.slice(8, 8 + 64 * 3) + proofWithPublicInputs.slice(lastIndex)
}

/**
 * Generate a proof for the given inputs and circuit.
 * @param inputs The inputs to the circuit
 * @param circuitId The ID of a previously set up circuit
 * @param vk The verification key (base64 encoded)
 * @returns The proof (hex encoded, including public inputs)
 */
export async function generateProof(inputs: { [key: string]: any }, circuitId: string, vk: string) {
  const { proof } = await enqueueProof<{ proof: string }>(() =>
    Noir.prove(inputs, circuitId, base64ToHex(vk)),
  )

  return {
    proofWithPublicInputs: proof,
  }
}

/**
 * Verify a proof using the given verification key.
 * @param proofWithPublicInputs The proof (including public inputs) to verify
 * @param circuitId The ID of a previously set up circuit
 * @param vk The verification key (base64 encoded)
 * @returns Whether the proof is valid
 */
export async function verifyProof(proofWithPublicInputs: string, circuitId: string, vk: string): Promise<boolean> {
  const { verified } = await Noir.verify(proofWithPublicInputs, circuitId, base64ToHex(vk))
  return verified
}

/**
 * Execute the circuit (witness generation only, no proof).
 */
export async function execute(inputs: { [key: string]: any }, circuitId: string): Promise<string[]> {
  const { witness } = await Noir.execute(inputs, circuitId)
  return witness as string[]
}

/**
 * Remove a previously set up circuit from memory.
 */
export async function clearCircuit(circuitId: string) {
  await Noir.clearCircuit(circuitId)
}

/**
 * Remove all previously set up circuits from memory.
 */
export async function clearAllCircuits() {
  await Noir.clearAllCircuits()
}
