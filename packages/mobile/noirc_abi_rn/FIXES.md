# Rust Compilation Fixes for noirc_abi_rn

## Issues Fixed

### 1. Missing `AcirField` Trait Import

**Error:** `from_hex` and `to_hex` methods not found on `FieldElement`

**Fix:** Added proper imports:

```rust
use acir::AcirField;  // Provides from_hex() and to_hex() methods
use acvm::FieldElement;
```

### 2. Incorrect Error Types Structure

**Error:** `no field 'name' on type '&(&ErrorSelector, &AbiErrorType)'`

**Fix:** Changed from iterating over tuples to using the proper BTreeMap API:

```rust
// OLD (incorrect):
abi.error_types.iter().find(|e| e.name.contains(...))

// NEW (correct):
abi.error_types.remove(&payload.selector)
```

The `error_types` field is a `BTreeMap<ErrorSelector, AbiErrorType>`, not a collection with name
fields.

### 3. Wrong Input Type for `abi.encode()`

**Error:** Expected `&BTreeMap<String, InputValue>`, found `&BTreeMap<String, Value>`

**Fix:** Added proper conversion from `JsonTypes` to `InputValue`:

```rust
let inputs: BTreeMap<String, JsonTypes> = ...;
let abi_map = abi.to_btree_map();
let parsed_inputs: BTreeMap<String, InputValue> = try_btree_map(abi_map, |(arg_name, abi_type)| {
    let value = inputs.get(&arg_name)?;
    InputValue::try_from_json(value.clone(), &abi_type, &arg_name)
        .map(|input_value| (arg_name, input_value))
})?;
```

### 4. Witness Serialization Method

**Error:** Used `bincode::serialize` directly on `WitnessMap`

**Fix:** Use the proper Noir serialization via `WitnessStack`:

```rust
let witness_stack: WitnessStack<FieldElement> = witness_map.into();
let serialized = witness_stack.serialize()?;
```

### 5. Error Decoding Implementation

**Fix:** Properly handle all three `AbiErrorType` variants:

```rust
match error_type {
    AbiErrorType::FmtString { .. } => {
        display_abi_error(&error_data, error_type).to_string()
    }
    AbiErrorType::Custom(typ) => {
        // Decode and convert to JSON
    }
    AbiErrorType::String { string } => string,
}
```

### 6. Added Missing Dependencies

Added to `Cargo.toml`:

- `iter-extended` - For `try_btree_map` helper
- `noirc_printable_type` - For `display_abi_error` function

### 7. Library Name Consistency

Updated all references from `noircabirn` to `noirc_abi_rn`:

- `Cargo.toml`: package and lib names
- Build script: library file paths
- Header file: include guard names

### 8. Rust Toolchain

Changed from `nightly` to stable `1.85.0` as specified by user in `rust-toolchain.toml`.

## API Alignment with Upstream

The implementation now correctly mirrors the WASM version (`noirc_abi_wasm/src/lib.rs`):

1. **serializeWitness**: Uses `WitnessStack::serialize()`
2. **abiDecodeError**: Handles all error type variants properly
3. **abiEncode**: Converts JsonTypes → InputValue → WitnessMap
4. **abiDecode**: Converts WitnessMap → InputValue → JsonTypes

## Dependencies Added

```toml
iter-extended = { git = "https://github.com/noir-lang/noir", rev = "5b65f9637e85a4177692c3190cb35ea678fb15e9" }
noirc_printable_type = { git = "https://github.com/noir-lang/noir", rev = "5b65f9637e85a4177692c3190cb35ea678fb15e9" }
```

## Next Steps

The code should now compile successfully. To build:

```bash
cd packages/mobile/noirc_abi_rn
./Scripts/build-noirc-abi-dev-cache.sh ios_sim
```

This will:

1. Download and compile all Noir dependencies
2. Build the Rust static library
3. Create the XCFramework (after building both ios_sim and ios)
