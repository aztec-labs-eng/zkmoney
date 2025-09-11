# BB Server

A Node.js server that exposes all BarretenbergSync methods via HTTP endpoints to eliminate WASM
dependencies from mobile applications.

## Purpose

This server acts as a bridge between mobile applications and the Barretenberg cryptographic library,
allowing mobile apps to perform cryptographic operations without loading WASM modules directly.

## Supported Operations

### AES128

- `POST /aes128/encrypt` - AES-128-CBC encryption
- `POST /aes128/decrypt` - AES-128-CBC decryption

### ECDSA

- `POST /ecdsa/computePublicKey` - Compute public key from private key
- `POST /ecdsa/constructSignature` - Create ECDSA signature
- `POST /ecdsa/recoverPublicKey` - Recover public key from signature
- `POST /ecdsa/verifySignature` - Verify ECDSA signature

### Grumpkin Curve

- `POST /grumpkin/mul` - Point multiplication
- `POST /grumpkin/add` - Point addition
- `POST /grumpkin/batchMul` - Batch point multiplication
- `POST /grumpkin/getRandomScalar` - Generate random scalar
- `POST /grumpkin/reduce512Buffer` - Reduce 512-bit buffer to field element

### Schnorr Signatures

- `POST /schnorr/computePublicKey` - Compute public key
- `POST /schnorr/constructSignature` - Create Schnorr signature
- `POST /schnorr/verifySignature` - Verify Schnorr signature

### Secp256k1 Curve

- `POST /secp256k1/mul` - Point multiplication
- `POST /secp256k1/getRandomScalar` - Generate random scalar
- `POST /secp256k1/reduce512Buffer` - Reduce 512-bit buffer to field element

### BN254 Field Operations

- `POST /bn254/sqrt` - Square root in BN254 field

### Cryptographic Hashing

- `POST /pedersen/commit` - Pedersen commitment
- `POST /pedersen/hash` - Pedersen hash
- `POST /pedersen/hashBuffer` - Pedersen hash from buffer
- `POST /poseidon2/hash` - Poseidon2 hash
- `POST /poseidon2/hashWithSeparator` - Poseidon2 hash with domain separator
- `POST /poseidon2/hashAccumulate` - Poseidon2 accumulate hash
- `POST /poseidon2/permutation` - Poseidon2 permutation
- `POST /poseidon2/hashBytes` - Poseidon2 hash from bytes

### Utilities

- `POST /randomBytes` - Generate random bytes
- `POST /acir/vkAsFieldsMegaHonk` - Convert verification key to fields
- `GET /health` - Health check endpoint

## Environment Variables

- `PORT` - Server port (default: 3001)
- `BB_WASM_PATH` - Path to Barretenberg WASM file

## Usage

```bash
# Install dependencies
npm install

# Development mode
npm run start:dev

# Build for production
npm run build

# Start production server
npm start

# Test the server (make sure it's running first)
npm run test:server
```

## API Format

All endpoints expect JSON payloads with hex-encoded strings for binary data:

```json
{
  "data": "0x1234567890abcdef",
  "key": "0xabcdef1234567890"
}
```

Responses return hex-encoded results:

```json
{
  "result": "0xfedcba0987654321"
}
```

## Rate Limiting

The server implements rate limiting (1000 requests per 15 minutes per IP) to prevent abuse.
