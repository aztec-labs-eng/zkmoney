# Foundation

forked from @aztec/foundation

## Modified folders/files

- crypto
    - sync: deleted
    - aes
    - ecdsa
    - grumpkin
    - keys
    - pedersen
    - poseidon
    - random
    - schnorr
    - secp256k1
    - and bb-client.ts

- fields: sqrt
- bigint-buffer: toBigIntBE and toBigIntLE

## Running Tests

### Prerequisites

Before running tests, ensure that `bb-swift` is built:

```bash
cd ../bb-swift
./Scripts/build-dev-cache.sh  # First build (slower, creates cache)
# or
./Scripts/build-dev.sh         # Subsequent builds (faster)
```

### Running Crypto Tests

The crypto tests use `bb-rn.js` which calls Swift CLI tester to test `bb-swift` methods.

**Run all crypto tests:**
```bash
pnpm test src/crypto
```

**Run specific crypto module:**
```bash
pnpm test src/crypto/pedersen
pnpm test src/crypto/poseidon
pnpm test src/crypto/ecdsa
pnpm test src/crypto/grumpkin
pnpm test src/crypto/schnorr
pnpm test src/crypto/aes128
pnpm test src/crypto/secp256k1
```

**Run with timeout (for longer tests):**
```bash
timeout 180 pnpm test src/crypto
```

### Test Architecture

```
foundation/crypto/*.test.ts
    ↓ (imports)
bb-rn.js/BarretenbergApiSyncTest
    ↓ (spawns)
bb-swift/Swift/Tests/CLITester (Swift CLI)
    ↓ (calls)
bb-swift/Rust/lib.rs (Rust FFI)
    ↓ (calls)
bb_rs (Native C++ barretenberg)
```

### Troubleshooting

If tests fail after code changes:

1. **Rebuild bb-swift:**
   ```bash
   cd ../bb-swift && ./Scripts/build-dev-cache.sh
   ```

2. **Rebuild bb-rn.js:**
   ```bash
   cd ../bb-rn.js && pnpm build
   ```

3. **Clear Swift build cache (if needed):**
   ```bash
   cd ../bb-swift && rm -rf .build && swift build
   ``` 