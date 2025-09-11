/**
 * This is the "main thread" implementation of BarretenbergWasm.
 * It spawns a bunch of "child thread" implementations.
 * In a browser context, this still runs on a worker, as it will block waiting on child threads.
 */
export class BarretenbergWasmMain {
  callWasmExport(
    funcName: string,
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ) {
    // const alloc = new HeapAllocator(this)
    // const inPtrs = alloc.getInputs(inArgs)
    // const outPtrs = alloc.getOutputPtrs(outLens)
    // this.call(funcName, ...inPtrs, ...outPtrs)
    // const outArgs = this.getOutputArgs(outLens, outPtrs, alloc)
    // alloc.freeAll()
    // return outArgs

    if (funcName === "bn254_fr_sqrt") {
      return this.bn254FrSqrt(inArgs, outLens)
    } else if (funcName === "ecc_grumpkin__mul") {
      return this.eccGrumpkinMul(inArgs, outLens)
    } else if (funcName === "ecc_grumpkin__add") {
      return this.eccGrumpkinAdd(inArgs, outLens)
    } else if (funcName === "ecc_grumpkin__batch_mul") {
      return this.eccGrumpkinBatchMul(inArgs, outLens)
    } else if (funcName === "ecc_grumpkin__get_random_scalar_mod_circuit_modulus") {
      return this.eccGrumpkinGetRandomScalarModCircuitModulus(inArgs, outLens)
    } else if (funcName === "ecc_grumpkin__reduce512_buffer_mod_circuit_modulus") {
      return this.eccGrumpkinReduce512BufferModCircuitModulus(inArgs, outLens)
    } else if (funcName === "schnorr_compute_public_key") {
      return this.schnorrComputePublicKey(inArgs, outLens)
    } else if (funcName === "schnorr_construct_signature") {
      return this.schnorrConstructSignature(inArgs, outLens)
    } else if (funcName === "schnorr_verify_signature") {
      return this.schnorrVerifySignature(inArgs, outLens)
    } else if (funcName === "ecc_secp256k1__mul") {
      return this.eccSecp256k1Mul(inArgs, outLens)
    } else if (funcName === "ecc_secp256k1__get_random_scalar_mod_circuit_modulus") {
      return this.eccSecp256k1GetRandomScalarModCircuitModulus(inArgs, outLens)
    } else if (funcName === "ecc_secp256k1__reduce512_buffer_mod_circuit_modulus") {
      return this.eccSecp256k1Reduce512BufferModCircuitModulus(inArgs, outLens)
    }

    throw new Error(`Unsupported WASM function: ${funcName}`)
  }

  private bn254FrSqrt(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("bn254_fr_sqrt not implemented in React Native mock")
  }

  private eccGrumpkinMul(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("ecc_grumpkin__mul not implemented in React Native mock")
  }

  private eccGrumpkinAdd(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("ecc_grumpkin__add not implemented in React Native mock")
  }

  private eccGrumpkinBatchMul(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("ecc_grumpkin__batch_mul not implemented in React Native mock")
  }

  private eccGrumpkinGetRandomScalarModCircuitModulus(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error(
      "ecc_grumpkin__get_random_scalar_mod_circuit_modulus not implemented in React Native mock",
    )
  }

  private eccGrumpkinReduce512BufferModCircuitModulus(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error(
      "ecc_grumpkin__reduce512_buffer_mod_circuit_modulus not implemented in React Native mock",
    )
  }

  private schnorrComputePublicKey(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("schnorr_compute_public_key not implemented in React Native mock")
  }

  private schnorrConstructSignature(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("schnorr_construct_signature not implemented in React Native mock")
  }

  private schnorrVerifySignature(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("schnorr_verify_signature not implemented in React Native mock")
  }

  private eccSecp256k1Mul(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error("ecc_secp256k1__mul not implemented in React Native mock")
  }

  private eccSecp256k1GetRandomScalarModCircuitModulus(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error(
      "ecc_secp256k1__get_random_scalar_mod_circuit_modulus not implemented in React Native mock",
    )
  }

  private eccSecp256k1Reduce512BufferModCircuitModulus(
    inArgs: (Uint8Array | number)[],
    outLens: (number | undefined)[],
  ): Uint8Array[] {
    throw new Error(
      "ecc_secp256k1__reduce512_buffer_mod_circuit_modulus not implemented in React Native mock",
    )
  }
}
