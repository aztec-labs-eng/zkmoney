# QuoteFPC (Multi-Asset Fee Payment Contract) — Detailed Implementation Report

## Overview

QuoteFPC is a token-based Fee Payment Contract for the Obsidion wallet. When a user exhausts their 20 free daily transactions (subsidised by AppAttestFPC), QuoteFPC acts as a fallback: the user pays for their own gas fees using tokens (primarily USDC) from their private balance, rather than having the operator subsidise them.

The system has three layers — a Noir smart contract, a backend quote-signing service, and a TypeScript client-side payment method — connected by Schnorr signatures over Poseidon2 hashes.

### Why QuoteFPC instead of the standard FPC?

| Property | Standard FPC | QuoteFPC |
|----------|-------------|----------|
| Asset selection | Hardcoded at deploy time | Per-quote, passed as argument |
| Transfer model | Private-to-public + teardown refund | Private-to-private, no refund |
| Price determination | On-chain or fixed | Off-chain quote, operator-signed |
| Signing key | Shared with other services | Independent Schnorr key pair |

---

## End-to-End Transaction Flow

```
User wants to send a transaction
  │
  ├── 1. Try AppAttest /approve
  │       ├── 200 OK → Use AppAttestFeePaymentMethod (free, subsidised)
  │       └── 429 / 403 → Fall back to QuoteFPC ↓
  │
  └── 2. QuoteFPC fallback:
          a. Client computes fj_amount from GasSettings.getFeeLimit()
          b. Client calls GET /fees/api/quote?user=...&accepted_asset=...&fj_amount=...
          c. Backend QuoteService computes aa_payment_amount, signs quote
          d. Client receives { aaPaymentAmount, validUntil, signature }
          e. Client creates QuoteFPCFeePaymentMethod with quote params
          f. Client sends transaction — contract verifies signature, transfers tokens
```

> Note: Step 2a-2b (the fallback wiring in `ObsidionWallet.createFeePaymentMethod()`) is not yet implemented. All other pieces are complete.

---

## Stage 1: Noir Smart Contract

**Directory:** `packages/aztec-contracts/contracts/fee_paying/quote_fpc/`

### Files

| File | Purpose |
|------|---------|
| `Nargo.toml` | Package manifest. Dependencies: `aztec` (v4.0.0-devnet.2-patch.1), `token` (local wonderland_token), `schnorr` (v0.1.3) |
| `src/main.nr` | Core contract: storage, constructor, `fee_entrypoint`, `assert_valid_quote`, `get_max_gas_cost` |
| `src/test.nr` | Test module root — declares `fee_entrypoint` and `utils` submodules |
| `src/test/fee_entrypoint.nr` | 7 test cases covering all validation paths |
| `src/test/utils.nr` | Test signing utilities with u256 modular arithmetic |

### Contract: `QuoteFPC` (main.nr)

#### Constants

```noir
global QUOTE_DOMAIN_SEPARATOR: Field = 0x465043;   // ASCII "FPC"
global MAX_QUOTE_TTL_SECONDS: u64 = 3600;           // 1 hour max validity
global GRUMPKIN_CURVE_B: Field = 17;                 // For on-curve check
```

#### Storage

A single `PublicImmutable<Config>` slot containing:

```noir
struct Config {
    operator: AztecAddress,         // receives token payments
    operator_pubkey_x: Field,       // Grumpkin public key x
    operator_pubkey_y: Field,       // Grumpkin public key y
}
```

No `accepted_asset` in storage — that is a per-quote parameter.

#### `constructor(operator, operator_pubkey_x, operator_pubkey_y)`

**Visibility:** Public, initializer

**What it does:**

1. **Validates operator is non-zero** — `assert(!operator.is_zero(), "invalid operator")`
2. **Validates public key is on the Grumpkin curve** — checks `y^2 == x^3 - 17` (the Grumpkin curve equation `y^2 = x^3 + b` where `b = -17`)
3. **Stores config** — calls `self.storage.config.initialize(Config { operator, operator_pubkey_x, operator_pubkey_y })`

#### `fee_entrypoint(accepted_asset, authwit_nonce, fj_fee_amount, aa_payment_amount, valid_until, quote_sig)`

**Visibility:** Private, `#[allow_phase_change]`

**Parameters:**

| Name | Type | Description |
|------|------|-------------|
| `accepted_asset` | `AztecAddress` | Token contract address (e.g. USDC) |
| `authwit_nonce` | `Field` | Fresh nonce for the transfer auth witness |
| `fj_fee_amount` | `u128` | Fee juice amount quoted |
| `aa_payment_amount` | `u128` | Token amount user pays |
| `valid_until` | `u64` | Unix timestamp when quote expires |
| `quote_sig` | `[u8; 64]` | 64-byte Schnorr signature |

**What it does, step by step:**

1. **Phase enforcement** — Reads `max_fees_per_gas` from gas settings. If any fee rate is > 0, asserts the function is running in the setup phase (not revertible).

2. **Reads config** — Loads operator address and public key from immutable storage via `self.storage.config.read()`.

3. **Gets sender** — `self.msg_sender()` to identify the calling user.

4. **Calls `assert_valid_quote()`** — Validates the operator's signature over the quote parameters (see below).

5. **Fee amount validation** — Calls `get_max_gas_cost()` to compute the actual maximum gas cost from the transaction's gas settings, then asserts `fj_fee_amount == max_fee`. This prevents a user from submitting a quote for less gas than the transaction actually needs.

6. **Token transfer** — Calls `Token::at(accepted_asset).transfer_private_to_private(sender, config.operator, aa_payment_amount, authwit_nonce).call(self.context)`. This is a private-to-private transfer from user to operator. The `authwit_nonce` ensures the user pre-authorized exactly this transfer with the FPC as caller.

7. **Sets fee payer** — `self.context.set_as_fee_payer()` marks the FPC contract as the entity paying gas fees (in fee juice) for this transaction.

8. **Ends setup phase** — `self.context.end_setup()` transitions the transaction from setup to execution phase.

#### `assert_valid_quote(context, operator_pubkey, accepted_asset, fj_fee_amount, aa_payment_amount, valid_until, user_address, quote_sig)`

**Visibility:** Contract library method (internal helper)

**What it does, step by step:**

1. **Computes quote hash** — Calls `compute_inner_authwit_hash` (Poseidon2) over a 7-field preimage:
   ```
   [QUOTE_DOMAIN_SEPARATOR, fpc_address, accepted_asset, fj_fee_amount,
    aa_payment_amount, valid_until, user_address]
   ```
   The `fpc_address` comes from `context.this_address()` — the contract's own address.

2. **Verifies Schnorr signature** — `schnorr::assert_valid_signature(operator_pubkey, quote_sig, quote_hash.to_be_bytes::<32>())`. If the signature doesn't match, the transaction fails. This binds ALL quote parameters to the operator's signing key.

3. **Pushes nullifier** — `context.push_nullifier(quote_hash)`. The quote hash becomes a nullifier in the Aztec state tree. If the same quote is submitted again, the duplicate nullifier causes the transaction to fail. This is the replay protection mechanism.

4. **Checks expiry** — Reads the anchor block timestamp via `context.get_anchor_block_header().global_variables.timestamp`, then asserts `anchor_ts <= valid_until` (quote is still valid).

5. **Checks TTL** — Computes `quote_ttl = valid_until - anchor_ts` and asserts `quote_ttl <= MAX_QUOTE_TTL_SECONDS` (3600). This prevents operators from issuing quotes that are valid for unreasonably long periods.

6. **Sets transaction expiry** — `context.set_expiration_timestamp(valid_until)`. If the transaction doesn't get mined before the quote expires, the entire transaction expires automatically.

#### `get_max_gas_cost(context) -> u128`

**Visibility:** Contract library method

**Computation:**
```
fee_per_da_gas * da_gas_limit + fee_per_l2_gas * l2_gas_limit
```

This reads gas settings from the private context and computes the maximum possible fee for the transaction in fee juice units.

### Contract Tests (fee_entrypoint.nr)

| # | Test Name | What It Validates |
|---|-----------|-------------------|
| 1 | `constructor_rejects_zero_operator` | Constructor fails with `"invalid operator"` when operator is `AztecAddress::zero()` |
| 2 | `fee_entrypoint_happy_path_transfers_expected_charge` | Full flow: mints tokens to user, signs quote, executes fee_entrypoint, verifies user balance decreased by `aa_payment_amount` and operator balance increased by `aa_payment_amount` |
| 3 | `fee_entrypoint_rejects_mismatched_fj_fee_amount` | Signs a quote with `fj_fee_amount` different from actual `max_gas_cost`, expects `"quoted fee amount mismatch"` |
| 4 | `fee_entrypoint_requires_fresh_transfer_authwit_each_call` | First call succeeds, second call with same transfer authwit nonce (but fresh quote) fails with `"Unknown auth witness for message hash"` — each transfer needs its own authorization |
| 5 | `fee_entrypoint_rejects_expired_quote` | Mines a block in the future so `anchor_ts > valid_until`, expects `"quote expired"` |
| 6 | `fee_entrypoint_rejects_overlong_quote_ttl` | Sets `valid_until = anchor_ts + 3601` (1 second over max), expects `"quote ttl too large"` |
| 7 | `fee_entrypoint_rejects_quote_bound_to_another_user` | Signs quote for user A, calls from user B. The `user_address` in the hash doesn't match `msg_sender`, so Schnorr verification fails |

### Test Utilities (utils.nr)

**`test_operator_pubkey()`** — Derives the Grumpkin public key from `TEST_SIGNING_KEY = 1` by computing `1 * G1` (generator point scalar multiplication).

**`test_schnorr_sign(message: [u8; 32]) -> [u8; 64]`** — Produces a valid Schnorr signature:
1. Computes public key `pk = G1` (since sk = 1)
2. Picks fixed nonce `k = 0xdead_beef_1234`
3. Computes `R = k * G1`
4. Computes `e = blake2s(pedersen_hash(R.x, pk.x, pk.y) || message)`
5. Computes `s = k - e * sk (mod Fq)`. Since `sk = 1`, this simplifies to `s = k - e (mod Fq)`
6. Returns `[s || e]` (32 bytes each, 64 bytes total)

The `sub_mod_fq()` function performs modular subtraction using u128-pair 256-bit arithmetic because Noir's native Field is BN254_Fr but the Grumpkin group order is BN254_Fq (a different modulus). Helper functions `be_bytes_to_u128_pair`, `u128_pair_to_be_bytes`, `gte_u256`, `sub_u256`, `add_u256` implement the necessary big-integer operations.

**`setup()`** — Creates a `TestEnvironment` with:
- An operator account (also the token minter)
- A user account
- A deployed Token contract (wonderland_token, minter=operator)
- A deployed QuoteFPC contract (operator=operator, pubkey from test key)

**`sign_quote(...)`** — Computes the quote hash using `compute_inner_authwit_hash` with the same 7-field preimage as the contract, then calls `test_schnorr_sign()` on the hash bytes.

**`private_balance(env, token_address, account)`** — Simulates calling `Token.balance_of_private(account)` to read the private balance.

---

## Stage 2: TypeScript Client-Side Payment Method

**Directory:** `packages/aztec-contracts/src/`

### Files

| File | Purpose |
|------|---------|
| `feePaymentMethod/quote_fee_payment_method.ts` | `QuoteFPCFeePaymentMethod` class implementing `FeePaymentMethod` |
| `artifacts/QuoteFPC.ts` | TypeScript contract class (`QuoteFPCContract`) — hand-written placeholder until codegen |
| `feePaymentMethod/index.ts` | Re-exports `quote_fee_payment_method` |
| `artifacts/index.ts` | Re-exports `QuoteFPC` |

### `QuoteFPCFeePaymentMethod` (quote_fee_payment_method.ts)

**Implements:** `FeePaymentMethod` from `@aztec/aztec.js/fee`

**Constructor parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `paymentContract` | `AztecAddress` | Deployed QuoteFPC contract address |
| `operatorAddress` | `AztecAddress` | Operator receiving token payment |
| `acceptedAsset` | `AztecAddress` | Token address (e.g. USDC) |
| `sender` | `AztecAddress` | User's Aztec address |
| `wallet` | `BaseWallet` | For creating auth witnesses |
| `gasSettings` | `GasSettings` | Fee computation settings |
| `aaPaymentAmount` | `bigint` | Token amount from the quote |
| `validUntil` | `bigint` | Quote expiry timestamp |
| `quoteSig` | `number[]` | 64-byte Schnorr signature as byte array |

#### `getExecutionPayload() -> ExecutionPayload`

This is the core method called by the Aztec SDK when building a transaction. It constructs everything needed for the FPC to pay fees on the user's behalf.

**Step by step:**

1. **Generate random nonce** — `const nonce = Fr.random()`. This will be the `authwit_nonce` for the token transfer, ensuring each transfer authorization is unique.

2. **Compute fee juice amount** — `const fjFeeAmount = this.gasSettings.getFeeLimit()`. This is the maximum fee the transaction can cost, derived from gas limits and fee-per-gas rates.

3. **Build transfer function call** — Constructs a `FunctionCall` for `transfer_private_to_private` on the token contract:
   - Resolves selector from signature: `"transfer_private_to_private((Field),(Field),u128,Field)"`
   - Args: `[sender, operatorAddress, aaPaymentAmount, nonce]`
   - Function type: `PRIVATE`

4. **Create auth witness** — `await this.wallet.createAuthWit(this.sender, { caller: this.paymentContract, call: transferCall })`. This authorizes the QuoteFPC contract (not the user directly) to call `transfer_private_to_private` on the token contract with these exact parameters. The auth witness is a cryptographic proof that the user consented to this specific transfer.

5. **Build fee_entrypoint function call** — Constructs a `FunctionCall` for `fee_entrypoint` on the QuoteFPC contract:
   - Resolves selector from signature: `"fee_entrypoint((Field),Field,u128,u128,u64,[u8;64])"`
   - Args: `[acceptedAsset, nonce, fjFeeAmount, aaPaymentAmount, validUntil, ...quoteSig (64 individual bytes)]`
   - Function type: `PRIVATE`

6. **Return execution payload** — `new ExecutionPayload([feeCall], [authWit], [], [], this.paymentContract)`. The payload contains:
   - `[feeCall]` — the function calls to execute
   - `[authWit]` — the auth witnesses to include
   - `this.paymentContract` — the fee payer (last argument)

#### `getAsset() -> AztecAddress`
Returns `this.acceptedAsset` (the token the user is paying with).

#### `getFeePayer() -> AztecAddress`
Returns `this.paymentContract` (the QuoteFPC contract, which pays gas in fee juice).

#### `getGasSettings() -> GasSettings`
Returns the gas settings passed at construction.

### `QuoteFPCContract` (QuoteFPC.ts)

Hand-written TypeScript contract artifact class. Provides type-safe wrappers for:

- `QuoteFPCContract.at(address, artifact, wallet)` — instantiate from deployed address
- `QuoteFPCContract.deploy(wallet, artifact, operator, operator_pubkey_x, operator_pubkey_y)` — deploy new instance
- `QuoteFPCContract.deployWithPublicKeys(...)` — deploy with explicit public keys
- `QuoteFPCContract.deployWithOpts(...)` — deploy with constructor method selection

**Type-safe methods declared:**
- `constructor(operator, operator_pubkey_x, operator_pubkey_y)`
- `fee_entrypoint(accepted_asset, authwit_nonce, fj_fee_amount, aa_payment_amount, valid_until, quote_sig)`
- `process_message(...)`, `public_dispatch(...)`, `sync_state()` — standard Aztec contract methods

**Storage layout:** Single `config` slot at `Fr(1n)`.

### Contract Service Integration

#### `constants.ts` — Changes

- Added `quoteFPC: "quoteFPC"` to `DEFAULT_CONTRACTS` object
- Added `DEFAULT_CONTRACTS.quoteFPC` to `DEFAULT_CONTRACTS_NAME` array
- Added `QUOTE_FPC = "quoteFPC"` to `FPCPaymentType` enum
- Added `case FPCPaymentType.QUOTE_FPC: return DEFAULT_CONTRACTS.quoteFPC` to `getFPCContractName()`

#### `utils.ts` — Changes

- Added import: `import QuoteFPCContractArtifactJson from '../../artifacts/target/quote_fpc/quote_fpc-QuoteFPC.json' with { type: 'json' }`
- Added artifact mapping in `getHardcodedArtifact()`:
  ```typescript
  if (contract === DEFAULT_CONTRACTS.quoteFPC) {
    artifactJson = QuoteFPCContractArtifactJson
  }
  ```

---

## Stage 3: Backend Quote Service

**Directory:** `packages/backend/fees/src/quoteService/` and `packages/backend/fees/src/routes/`

### Files

| File | Purpose |
|------|---------|
| `quoteService/quoteSigner.ts` | `QuoteSigner` class — computes quote hashes and Schnorr signatures |
| `quoteService/quoteService.ts` | `QuoteService` class — orchestrates exchange rate computation and signing |
| `quoteService/index.ts` | Public exports |
| `routes/quote.ts` | Express router with `GET /fees/api/quote` endpoint |

### `QuoteSigner` (quoteSigner.ts)

Handles the cryptographic operations for quote signing.

**Constant:** `QUOTE_DOMAIN_SEPARATOR = Fr.fromHexString("0x465043")` — must match the contract's `0x465043` ("FPC" in ASCII).

#### `QuoteParams` interface

```typescript
{
  fpcAddress: AztecAddress      // QuoteFPC contract address
  acceptedAsset: AztecAddress   // Token address
  fjFeeAmount: bigint           // Fee juice amount
  aaPaymentAmount: bigint       // Token payment amount
  validUntil: bigint            // Unix timestamp expiry
  userAddress: AztecAddress     // User's address
}
```

#### `constructor(privateKeyBytes: Buffer)`

1. Converts the 32-byte buffer to a `GrumpkinScalar` via `GrumpkinScalar.fromBuffer(privateKeyBytes)`
2. Creates a new `Schnorr` instance for signature operations

#### `getPublicKey() -> { x: Buffer, y: Buffer }`

1. Calls `this.schnorr.computePublicKey(this.privateKey)` to derive the Grumpkin public key
2. Converts to a 64-byte buffer via `.toBuffer()`
3. Splits into two 32-byte buffers: `x = buf[0:32]`, `y = buf[32:64]`

#### `getPublicKeyFr() -> { x: Fr, y: Fr }`

Wraps `getPublicKey()` and converts each buffer to an `Fr` field element. Used when deploying the contract (constructor needs `Field` parameters).

#### `static computeQuoteHash(params: QuoteParams) -> Fr`

Computes the same hash as the Noir contract's `assert_valid_quote()`:

```typescript
computeInnerAuthWitHash([
  QUOTE_DOMAIN_SEPARATOR,        // 0x465043
  params.fpcAddress.toField(),   // contract address
  params.acceptedAsset.toField(),// token address
  new Fr(params.fjFeeAmount),    // fee juice amount
  new Fr(params.aaPaymentAmount),// token payment amount
  new Fr(params.validUntil),     // expiry timestamp
  params.userAddress.toField(),  // user address
])
```

`computeInnerAuthWitHash` is an Aztec SDK function that applies Poseidon2 hashing to the field array. The exact same function is used in the Noir contract, ensuring hash compatibility.

#### `signQuote(params: QuoteParams) -> Buffer`

1. Computes the quote hash via `QuoteSigner.computeQuoteHash(params)`
2. Signs it: `this.schnorr.constructSignature(quoteHash.toBuffer(), this.privateKey)`
3. Returns the signature as a 64-byte `Buffer`

### `QuoteService` (quoteService.ts)

Orchestrates quote generation — computes the token payment amount from exchange rates and delegates signing.

#### Constructor

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `signer` | `QuoteSigner` | — | The signing engine |
| `fpcAddress` | `AztecAddress` | — | Deployed QuoteFPC contract address |
| `rateNum` | `bigint` | — | Exchange rate numerator |
| `rateDen` | `bigint` | — | Exchange rate denominator |
| `feeBips` | `number` | — | Operator margin in basis points |
| `validitySeconds` | `number` | `300` | Quote validity window |

#### `getQuote(user, acceptedAsset, fjAmount) -> QuoteResponse`

**Step by step:**

1. **Compute token payment amount** using ceiling division:
   ```
   numerator = fjAmount * rateNum * (10000 + feeBips)
   denominator = rateDen * 10000
   aaPaymentAmount = ceil(numerator / denominator)
   ```
   The ceiling division is implemented as `(numerator + denominator - 1n) / denominator`.

   **Examples:**
   - 1:1 rate, 0 bips, 10000 fj → `10000 * 1 * 10000 / (1 * 10000)` = 10000 tokens
   - 1:1 rate, 100 bips (1%), 10000 fj → `10000 * 1 * 10100 / (1 * 10000)` = 10100 tokens
   - 2:1 rate, 0 bips, 1000 fj → `1000 * 2 * 10000 / (1 * 10000)` = 2000 tokens
   - 1:3 rate, 0 bips, 10 fj → `ceil(10 * 1 * 10000 / (3 * 10000))` = ceil(3.33) = 4 tokens

2. **Compute expiry timestamp** — `validUntil = Math.floor(Date.now() / 1000) + validitySeconds`

3. **Assemble QuoteParams** — packages all parameters into the `QuoteParams` struct matching the contract's hash preimage.

4. **Sign** — `await this.signer.signQuote(params)` produces the 64-byte Schnorr signature.

5. **Return QuoteResponse:**
   ```typescript
   {
     acceptedAsset: string,      // AztecAddress as string
     fjAmount: string,           // fee juice amount as string
     aaPaymentAmount: string,    // token payment as string
     validUntil: number,         // Unix timestamp (seconds)
     signature: string,          // 64-byte sig, hex-encoded (128 chars)
   }
   ```

### `createQuoteRouter(service)` (routes/quote.ts)

Creates an Express router with a single endpoint.

#### `GET /fees/api/quote`

**Query parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `user` | `string` | User's Aztec address |
| `accepted_asset` | `string` | Token address |
| `fj_amount` | `string` | Fee juice amount (bigint as string) |

**Step by step:**

1. **Validate params** — If any of `user`, `accepted_asset`, `fj_amount` are missing, returns 400 with error message.
2. **Parse addresses** — `AztecAddress.fromString()` for user and asset.
3. **Parse amount** — `BigInt(fj_amount)` for the fee juice amount.
4. **Generate quote** — `await service.getQuote(userAddress, assetAddress, fjAmount)`.
5. **Return JSON** — The `QuoteResponse` object.
6. **Error handling** — Catches exceptions and returns 500 with error message.

### Express App Integration (app.ts)

The quote service is conditionally initialised at startup:

```typescript
if (process.env.QUOTE_SERVICE_PRIVATE_KEY && process.env.FPC_MULTI_ASSET_ADDRESS) {
  const quoteKeyBytes = Buffer.from(process.env.QUOTE_SERVICE_PRIVATE_KEY, "hex")
  const quoteSigner = new QuoteSigner(quoteKeyBytes)
  const fpcAddress = AztecAddress.fromString(process.env.FPC_MULTI_ASSET_ADDRESS)
  const rateNum = BigInt(process.env.QUOTE_RATE_NUM || "1")
  const rateDen = BigInt(process.env.QUOTE_RATE_DEN || "1")
  const feeBips = Number(process.env.QUOTE_FEE_BIPS || "0")
  const validitySeconds = Number(process.env.QUOTE_VALIDITY_SECONDS || "300")

  const quoteService = new QuoteService(quoteSigner, fpcAddress, rateNum, rateDen, feeBips, validitySeconds)
  app.use("/fees/api/quote", createQuoteRouter(quoteService))
}
```

**Both** `QUOTE_SERVICE_PRIVATE_KEY` and `FPC_MULTI_ASSET_ADDRESS` must be set, otherwise the endpoint is not mounted at all.

---

## Stage 4: Deployment Infrastructure

### `FPCDeployer.deployQuoteFPC()` (FPCDeployer.ts:244-284)

**Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `operatorAddress` | `AztecAddress` | Operator receiving token payments |
| `operatorPubkeyX` | `Fr` | Grumpkin public key x coordinate |
| `operatorPubkeyY` | `Fr` | Grumpkin public key y coordinate |
| `deployerAddress` | `AztecAddress` | Address deploying the contract |
| `deployOptions` | `SendInteractionOptions?` | Optional fee payment method, etc. |

**Step by step:**

1. **Load artifact** — `this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.quoteFPC)` loads the compiled Noir contract artifact from the contract service (which resolves to the JSON at `artifacts/target/quote_fpc/quote_fpc-QuoteFPC.json`).

2. **Deploy contract** — `QuoteFPCContract.deploy(this.wallet, artifact, operatorAddress, operatorPubkeyX, operatorPubkeyY).send(deployOptions || { from: deployerAddress })`. This sends the deployment transaction to the Aztec network.

3. **Get contract instance** — `this.wallet.node.getContract(fpcAddress)` retrieves the deployed contract instance from the node.

4. **Register with PXE** — `this.wallet.pxe.registerContract({ instance, artifact })` and `this.wallet.pxe.registerContractClass(artifact)` make the contract known to the local PXE (Private eXecution Environment) so it can be called.

5. **Register with ContractService** — `this.contractService.setContractAddress(DEFAULT_CONTRACTS.quoteFPC, fpcAddress)` persists the contract address for future lookups.

6. **Return RegisteredFPC** — Returns the contract details with `assetAddress: AztecAddress.ZERO` (multi-asset, no single accepted asset) and `paymentType: FPCPaymentType.QUOTE_FPC`.

### `FPCManager.deployAndFundQuoteFPC()` (FPCManager.ts:328-393)

Full deployment + funding workflow. Mirrors `deploySponsoredFPCWithFunding()`.

**Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `operatorAddress` | `AztecAddress` | Operator receiving token payments |
| `operatorPubkeyX` | `Fr` | Grumpkin public key x coordinate |
| `operatorPubkeyY` | `Fr` | Grumpkin public key y coordinate |
| `options.network` | `string` | "sandbox", "testnet", or "mainnet" |
| `options.existingSponsoredPaymentMethod` | `FeePaymentMethod?` | Pay deployment fees with this |
| `options.feeJuiceAmount` | `bigint?` | Amount to fund (default 1000e18) |
| `options.minBalanceThreshold` | `bigint?` | Skip funding if above this (default 100e18) |
| `options.bridgeTimeoutSeconds` | `number?` | L1→L2 bridge timeout (default 120) |

**Step by step:**

1. **Deploy** — Calls `this.fpcService.deployQuoteFPC(operatorAddress, operatorPubkeyX, operatorPubkeyY, adminAddress, deployOptions)`. If a sponsored payment method is provided, it's used to pay the deployment gas fees.

2. **Check balance** — `this.bridgingService.getL2Balance(fpc.address, adminAddress)`. If the FPC already has enough fee juice (>= `minBalanceThreshold`), skip funding.

3. **Bridge fee juice** — If balance is insufficient, calls `this.bridgingService.bridge(feeJuiceAmount, fpc.address, isSandbox, bridgeTimeoutSeconds, this.adminAccount)` to send fee juice from L1 to L2 targeted at the FPC contract.

4. **Claim fee juice** — `this.bridgingService.claim(bridgeResult, fpc.address, adminAddress, false, existingSponsoredPaymentMethod)` claims the bridged fee juice on L2, making it available to the FPC.

5. **Verify balance** — Reads the final balance and logs it.

6. **Return** — Returns the deployed FPC details.

---

## Stage 5: Client Fallback Logic (Not Implemented)

The orchestration that tries AppAttest first and falls back to QuoteFPC on 429/403 has not been wired up. This would go in `ObsidionWallet.createFeePaymentMethod()` or a new utility function.

The intended flow:
1. Try `POST /fees/api/app-attest/approve`
2. If 200 OK → create `AppAttestFeePaymentMethod` (free transaction)
3. If 429 (rate limit) or 403 (forbidden) → fall back:
   a. Compute `fjAmount` from `GasSettings.getFeeLimit()`
   b. Call `GET /fees/api/quote?user=...&accepted_asset=...&fj_amount=...`
   c. Parse the `QuoteResponse`
   d. Create `QuoteFPCFeePaymentMethod` with the response data
   e. Use it as the fee payment method for the transaction

---

## Stage 6: Backend Tests

**Directory:** `packages/backend/fees/test/quoteService/`

### `quoteSigner.test.ts` — 6 tests

| # | Test | What It Validates | Key Assertions |
|---|------|-------------------|----------------|
| 1 | `should produce a 64-byte signature` | Signature length | `sig.length === 64` |
| 2 | `should produce verifiable signatures` | Round-trip: sign then verify | Computes hash, derives public key from same private key, calls `schnorr.verifySignature()` → `true` |
| 3 | `should return public key as Fr values` | `getPublicKeyFr()` | Both `pk.x` and `pk.y` are `instanceof Fr` |
| 4 | `should produce different signatures for different amounts` | Parameter sensitivity | Two quotes with different `aaPaymentAmount` produce different signatures |
| 5 | `should produce different signatures for different users` | User binding | Two quotes with different `userAddress` produce different signatures |
| 6 | `should compute deterministic quote hashes` | Hash determinism | Same params → same hash on two calls |

### `quoteService.test.ts` — 8 tests

| # | Test | What It Validates | Key Assertions |
|---|------|-------------------|----------------|
| 1 | `should compute 1:1 exchange rate with zero fee bips` | Base case | `aaPaymentAmount === 1000n` for `fjAmount = 1000n` |
| 2 | `should apply fee bips correctly` | 100 bips = 1% | `aaPaymentAmount === 10100n` for `fjAmount = 10000n` |
| 3 | `should apply exchange rate correctly` | 2:1 rate | `aaPaymentAmount === 2000n` for `fjAmount = 1000n` |
| 4 | `should ceil division for fractional amounts` | 1:3 rate | `aaPaymentAmount === 4n` for `fjAmount = 10n` (ceil(10/3)) |
| 5 | `should set validUntil in the future` | Timestamp math | `validUntil` is between `now + 299` and `now + 301` |
| 6 | `should return hex-encoded 128-char signature` | Encoding | Length 128, matches `/^[0-9a-f]+$/` |
| 7 | `should return correct accepted asset` | Pass-through | `quote.acceptedAsset === usdcAddress.toString()` |
| 8 | `should use custom validity seconds` | Config | With 600s validity, `validUntil` is ~600s in the future |

### `fpcMultiAsset.integration.test.ts` — 4 tests

| # | Test | What It Validates | Key Assertions |
|---|------|-------------------|----------------|
| 1 | `should generate a quote and verify the signature end-to-end` | Full flow: QuoteService → hash → verify | Generates quote, reconstructs hash from response params, verifies Schnorr signature with independently derived public key |
| 2 | `should produce unique signatures for different users` | User isolation | Different user addresses → different signatures |
| 3 | `should produce unique signatures for different assets` | Asset isolation | Different asset addresses → different signatures |
| 4 | `should produce public key matching the signing key` | Key derivation consistency | `signer.getPublicKey()` matches `schnorr.computePublicKey(privKey)` independently |

---

## Security Model Summary

| Protection | Mechanism | Where Enforced |
|------------|-----------|----------------|
| Parameter binding | Schnorr signature covers all 7 fields | `assert_valid_quote()` in contract |
| Replay prevention | Quote hash pushed as nullifier | `context.push_nullifier(quote_hash)` in contract |
| Transfer authorization | Fresh auth witness nonce per call | `wallet.createAuthWit()` in client, consumed by token contract |
| Fee underpayment | `fj_fee_amount == max_gas_cost` assertion | `fee_entrypoint()` in contract |
| Quote expiry | `anchor_ts <= valid_until` | `assert_valid_quote()` in contract |
| TTL cap | `valid_until - anchor_ts <= 3600` | `assert_valid_quote()` in contract |
| User binding | User address in hash preimage | `assert_valid_quote()` in contract |
| Key separation | Independent Schnorr key pair | `QUOTE_SERVICE_PRIVATE_KEY` env var (separate from `APP_ATTEST_SIGNING_KEY`) |
| Transaction expiry | `set_expiration_timestamp(valid_until)` | `assert_valid_quote()` in contract |

---

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `QUOTE_SERVICE_PRIVATE_KEY` | Yes (to enable) | — | 32-byte Grumpkin private key, hex-encoded |
| `FPC_MULTI_ASSET_ADDRESS` | Yes (to enable) | — | Deployed QuoteFPC contract address |
| `QUOTE_RATE_NUM` | No | `"1"` | Exchange rate numerator |
| `QUOTE_RATE_DEN` | No | `"1"` | Exchange rate denominator |
| `QUOTE_FEE_BIPS` | No | `"0"` | Operator margin in basis points (100 = 1%) |
| `QUOTE_VALIDITY_SECONDS` | No | `"300"` | Quote validity window in seconds |

---

## File Inventory

### New Files (Created)

| File | Stage | Lines |
|------|-------|-------|
| `contracts/fee_paying/quote_fpc/Nargo.toml` | 1 | 10 |
| `contracts/fee_paying/quote_fpc/src/main.nr` | 1 | 164 |
| `contracts/fee_paying/quote_fpc/src/test.nr` | 1 | 2 |
| `contracts/fee_paying/quote_fpc/src/test/fee_entrypoint.nr` | 1 | 276 |
| `contracts/fee_paying/quote_fpc/src/test/utils.nr` | 1 | 222 |
| `aztec-contracts/src/artifacts/QuoteFPC.ts` | 2 | 127 |
| `aztec-contracts/src/feePaymentMethod/quote_fee_payment_method.ts` | 2 | 105 |
| `backend/fees/src/quoteService/quoteSigner.ts` | 3 | 83 |
| `backend/fees/src/quoteService/quoteService.ts` | 3 | 75 |
| `backend/fees/src/quoteService/index.ts` | 3 | 4 |
| `backend/fees/src/routes/quote.ts` | 3 | 43 |
| `backend/fees/test/quoteService/quoteSigner.test.ts` | 6 | 109 |
| `backend/fees/test/quoteService/quoteService.test.ts` | 6 | 98 |
| `backend/fees/test/quoteService/fpcMultiAsset.integration.test.ts` | 6 | 105 |

### Modified Files

| File | Stage | What Changed |
|------|-------|-------------|
| `aztec-contracts/src/feePaymentMethod/index.ts` | 2 | Added `quote_fee_payment_method` export |
| `aztec-contracts/src/artifacts/index.ts` | 2 | Added `QuoteFPC` export |
| `aztec-contracts/src/services/contractService/constants.ts` | 2 | Added `quoteFPC` to contracts, enum, name array, and switch |
| `aztec-contracts/src/services/contractService/utils.ts` | 2 | Added JSON import and artifact mapping for quoteFPC |
| `backend/fees/src/FPCDeployer.ts` | 4 | Added `deployQuoteFPC()` method |
| `backend/fees/src/FPCManager.ts` | 4 | Added `deployAndFundQuoteFPC()` method |
| `backend/fees/app.ts` | 3 | Added conditional quote service initialisation and route mounting |

---

## Remaining Work

1. **Compile Noir contract** — `cd contracts/fee_paying/quote_fpc && nargo compile && nargo test`
2. **Run backend tests** — `cd packages/backend/fees && pnpm test`
3. **Replace hand-written artifact** — After compilation, run codegen to replace `QuoteFPC.ts` with generated output
4. **Commit untracked files** — quoteService/, routes/quote.ts, test/quoteService/
5. **Implement Stage 5** — Wire up client fallback logic in `ObsidionWallet.createFeePaymentMethod()`
6. **Clean up `quotefpc.test.ts`** — Currently contains only TODO comments; either implement or remove
