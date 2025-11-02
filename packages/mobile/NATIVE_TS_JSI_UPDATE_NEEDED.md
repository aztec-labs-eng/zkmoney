# native.ts JSI Update - Remaining Methods

This document lists all the methods in `native.ts` that need JSI routing added.

## ✅ Already Updated

- `acirProveAztecClient` - JSI with async Promise
- `srsInitSrs` - JSI with sync
- `srsInitGrumpkinSrs` - JSI with sync
- `acirGatesAztecClient` - JSI with async Promise
- `pedersenCommit` - JSI with async
- `pedersenHash` - JSI with async
- `pedersenHashes` - JSI with async
- `pedersenHashBuffer` - JSI with async

## ⏳ Need to Add JSI Routing

### Poseidon2 (4 methods)

```typescript
async poseidon2Hash(inputsBuffer: Fr[]): Promise<Fr> {
  if (hasJSI && typeof jsi.poseidon2Hash === "function") {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32)
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
    }
    const { buffer, byteOffset, byteLength } = inputBytes
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.poseidon2Hash(inputAB)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }
  // fallback...
}

async poseidon2Hashes(inputsBuffer: Fr[]): Promise<Fr> {
  if (hasJSI && typeof jsi.poseidon2Hashes === "function") {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32)
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
    }
    const { buffer, byteOffset, byteLength } = inputBytes
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.poseidon2Hashes(inputAB)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }
  // fallback...
}

async poseidon2Permutation(inputsBuffer: Fr[]): Promise<Fr[]> {
  if (hasJSI && typeof jsi.poseidon2Permutation === "function") {
    const inputBytes = new Uint8Array(inputsBuffer.length * 32)
    for (let i = 0; i < inputsBuffer.length; i++) {
      inputBytes.set(inputsBuffer[i].toBuffer(), i * 32)
    }
    const { buffer, byteOffset, byteLength } = inputBytes
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.poseidon2Permutation(inputAB)
    const resultBytes = new Uint8Array(resultAB)
    // Parse: 4-byte length + Fr elements (32 bytes each)
    const count = new DataView(resultBytes.buffer, resultBytes.byteOffset, 4).getUint32(0, false)
    const frs: Fr[] = []
    for (let i = 0; i < count; i++) {
      const offset = 4 + i * 32
      frs.push(Fr.fromBuffer(Buffer.from(resultBytes.slice(offset, offset + 32))))
    }
    return frs
  }
  // fallback...
}

async poseidon2HashAccumulate(inputsBuffer: Fr[]): Promise<Fr> {
  // Note: This uses poseidon2Hash internally, no separate JSI binding needed
  return this.poseidon2Hash(inputsBuffer)
}
```

### Blake2s (2 methods)

```typescript
async blake2s(data: Uint8Array): Promise<Buffer32> {
  if (hasJSI && typeof jsi.blake2s === "function") {
    const { buffer, byteOffset, byteLength } = data
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.blake2s(inputAB)
    return Buffer32.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }
  // fallback...
}

async blake2sToField(data: Uint8Array): Promise<Fr> {
  if (hasJSI && typeof jsi.blake2sToField === "function") {
    const { buffer, byteOffset, byteLength } = data
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.blake2sToField(inputAB)
    return Fr.fromBuffer(Buffer.from(new Uint8Array(resultAB)))
  }
  // fallback...
}
```

### AES (2 methods)

```typescript
async aesEncryptBufferCbc(input: Uint8Array, iv: Uint8Array, key: Uint8Array, length: number): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.aesEncryptBufferCbc === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = input
    const inputAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = iv
    const ivAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = key
    const keyAB = buf3.slice(off3, off3 + len3)
    const resultAB = await jsi.aesEncryptBufferCbc(inputAB, ivAB, keyAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async aesDecryptBufferCbc(input: Uint8Array, iv: Uint8Array, key: Uint8Array, length: number): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.aesDecryptBufferCbc === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = input
    const inputAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = iv
    const ivAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = key
    const keyAB = buf3.slice(off3, off3 + len3)
    const resultAB = await jsi.aesDecryptBufferCbc(inputAB, ivAB, keyAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}
```

### BN254 (1 method)

```typescript
async bn254FrSqrt(fr: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.bn254FrSqrt === "function") {
    const { buffer, byteOffset, byteLength } = fr
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.bn254FrSqrt(inputAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}
```

### Grumpkin ECC (5 methods)

```typescript
async eccGrumpkinMul(point: Buffer, scalar: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccGrumpkinMul === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point
    const pointAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalar
    const scalarAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccGrumpkinMul(pointAB, scalarAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async eccGrumpkinAdd(point1: Buffer, point2: Buffer): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccGrumpkinAdd === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point1
    const point1AB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = point2
    const point2AB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccGrumpkinAdd(point1AB, point2AB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async eccGrumpkinBatchMul(points: Buffer, scalars: Uint8Array, length: number): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccGrumpkinBatchMul === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = points
    const pointsAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalars
    const scalarsAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccGrumpkinBatchMul(pointsAB, scalarsAB, length)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccGrumpkinGetRandomScalarModCircuitModulus === "function") {
    const resultAB = await jsi.eccGrumpkinGetRandomScalarModCircuitModulus()
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async eccGrumpkinReduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccGrumpkinReduce512BufferModCircuitModulus === "function") {
    const { buffer, byteOffset, byteLength } = uint512Buf
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.eccGrumpkinReduce512BufferModCircuitModulus(inputAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}
```

### ECDSA (4 methods)

```typescript
async ecdsaComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.ecdsaComputePublicKey === "function") {
    const { buffer, byteOffset, byteLength } = privateKey
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.ecdsaComputePublicKey(inputAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async ecdsaConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.ecdsaConstructSignature === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = privateKey
    const keyAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.ecdsaConstructSignature(msgAB, keyAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async ecdsaRecoverPublicKey(msg: Uint8Array, sigR: Uint8Array, sigS: Uint8Array, sigV: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.ecdsaRecoverPublicKeyFromSignature === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = sigR
    const rAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = sigS
    const sAB = buf3.slice(off3, off3 + len3)
    const v = sigV[0] // Extract single byte
    const resultAB = await jsi.ecdsaRecoverPublicKeyFromSignature(msgAB, rAB, sAB, v)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async ecdsaVerifySignature(msg: Uint8Array, publicKey: Uint8Array, sigR: Uint8Array, sigS: Uint8Array, sigV: Uint8Array): Promise<boolean> {
  if (hasJSI && typeof jsi.ecdsaVerifySignature === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = publicKey
    const pkAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = sigR
    const rAB = buf3.slice(off3, off3 + len3)
    const { buffer: buf4, byteOffset: off4, byteLength: len4 } = sigS
    const sAB = buf4.slice(off4, off4 + len4)
    const v = sigV[0] // Extract single byte
    return await jsi.ecdsaVerifySignature(msgAB, pkAB, rAB, sAB, v)
  }
  // fallback...
}
```

### Schnorr (3 methods)

```typescript
async schnorrComputePublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.schnorrComputePublicKey === "function") {
    const { buffer, byteOffset, byteLength } = privateKey
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.schnorrComputePublicKey(inputAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async schnorrConstructSignature(msg: Uint8Array, privateKey: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.schnorrConstructSignature === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = privateKey
    const keyAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.schnorrConstructSignature(msgAB, keyAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async schnorrVerifySignature(msg: Uint8Array, publicKey: Uint8Array, sigS: Uint8Array, sigE: Uint8Array): Promise<boolean> {
  if (hasJSI && typeof jsi.schnorrVerifySignature === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = msg
    const msgAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = publicKey
    const pkAB = buf2.slice(off2, off2 + len2)
    const { buffer: buf3, byteOffset: off3, byteLength: len3 } = sigS
    const sAB = buf3.slice(off3, off3 + len3)
    const { buffer: buf4, byteOffset: off4, byteLength: len4 } = sigE
    const eAB = buf4.slice(off4, off4 + len4)
    return await jsi.schnorrVerifySignature(msgAB, pkAB, sAB, eAB)
  }
  // fallback...
}
```

### Secp256k1 ECC (3 methods)

```typescript
async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccSecp256k1Mul === "function") {
    const { buffer: buf1, byteOffset: off1, byteLength: len1 } = point
    const pointAB = buf1.slice(off1, off1 + len1)
    const { buffer: buf2, byteOffset: off2, byteLength: len2 } = scalar
    const scalarAB = buf2.slice(off2, off2 + len2)
    const resultAB = await jsi.eccSecp256k1Mul(pointAB, scalarAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccSecp256k1GetRandomScalarModCircuitModulus === "function") {
    const resultAB = await jsi.eccSecp256k1GetRandomScalarModCircuitModulus()
    return new Uint8Array(resultAB)
  }
  // fallback...
}

async eccSecp256k1Reduce512BufferModCircuitModulus(uint512Buf: Uint8Array): Promise<Uint8Array> {
  if (hasJSI && typeof jsi.eccSecp256k1Reduce512BufferModCircuitModulus === "function") {
    const { buffer, byteOffset, byteLength } = uint512Buf
    const inputAB = buffer.slice(byteOffset, byteOffset + byteLength)
    const resultAB = await jsi.eccSecp256k1Reduce512BufferModCircuitModulus(inputAB)
    return new Uint8Array(resultAB)
  }
  // fallback...
}
```

## 🚫 Unsupported Methods (Comment Out)

These methods are not used by the mobile wallet and should be commented out or marked as
unsupported:

- `acirGetCircuitSizes`
- `acirProveAndVerifyUltraHonk`
- `acirProveAndVerifyMegaHonk`
- `acirVerifyAztecClient`
- `acirLoadVerificationKey`
- `acirInitVerificationKey`
- `acirGetVerificationKey`
- `acirGetProvingKey`
- `acirVerifyProof`
- `acirGetSolidityVerifier`
- `acirHonkSolidityVerifier`
- `acirSerializeProofIntoFields`
- `acirSerializeVerificationKeyIntoFields`
- `acirProveUltraHonk`
- `acirProveUltraKeccakHonk`
- `acirProveUltraKeccakZkHonk`
- `acirProveUltraStarknetHonk`
- `acirProveUltraStarknetZkHonk`
- `acirVerifyUltraHonk`
- `acirVerifyUltraKeccakHonk`
- `acirVerifyUltraKeccakZkHonk`
- `acirVerifyUltraStarknetHonk`
- `acirVerifyUltraStarknetZkHonk`
- `acirWriteVkUltraHonk`
- `acirWriteVkUltraKeccakHonk`
- `acirWriteVkUltraKeccakZkHonk`
- `acirWriteVkUltraStarknetHonk`
- `acirWriteVkUltraStarknetZkHonk`
- `acirProofAsFieldsUltraHonk`
- `acirVkAsFieldsUltraHonk`
- `testThreads`
- `commonInitSlabAllocator`

## Notes

1. **All JSI calls are now async** - They return Promises even though the native execution is
   synchronous
2. **Zero-copy transfer** - Using `ArrayBuffer.slice()` to extract underlying buffer
3. **Type safety** - Converting results back to appropriate types (`Fr`, `Point`, `Uint8Array`,
   `boolean`)
4. **Fallback support** - All methods fall back to Promise bridge if JSI unavailable
5. **Function existence checks** - Using `typeof jsi.methodName === "function"` to detect JSI
   availability per-method

---

**Total methods to update**: 24 (excluding already updated ones)  
**Est. time**: 1-2 hours for implementation + testing
