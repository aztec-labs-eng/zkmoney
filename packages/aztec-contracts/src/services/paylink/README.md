# Paylink Processor Architecture

This module provides a clean abstraction for computing commitment hashes for different types of
paylinks (email, name, twitter). Each paylink type commits to different data.

## Quick Start

### Computing Commitment Hashes

```typescript
import { PaylinkService } from "./PaylinkService"

const paylinkService = new PaylinkService(wallet, sender, tokenService, contractService)

// Email paylink - just pass the email string
const emailHash = await paylinkService.computeCommitmentHash("email", "user@example.com")
console.log("Email hash:", emailHash.toString())

// Name paylink - pass {firstName, lastName}
const nameHash = await paylinkService.computeCommitmentHash("zkp_name", {
  firstName: "Alice",
  lastName: "Smith",
})
console.log("Name hash:", nameHash.toString())

// Twitter paylink - just pass the username string
const twitterHash = await paylinkService.computeCommitmentHash("twitter", "niallinio")
console.log("Twitter hash:", twitterHash.toString())
```

That's it! Each processor handles the specific hashing logic for its type.

## What Each Type Commits To

### Email Paylink

- **Input**: Email string (e.g., `"user@example.com"`)
- **Commits to**: poseidon2 hash of email address
- **Contract**: `sendToEmail`

### Name Paylink (zkPassport)

- **Input**: `{ firstName: string, lastName: string }`
- **Commits to**: zkPassport parameter commitment from name
- **Contract**: `zkpEscrow`

### Twitter Paylink (zkTLS)

- **Input**: Username string (e.g., `"niallinio"`)
- **Commits to**: SHA-256 hash of quoted username (`"niallinio"`)
- **Contract**: `twitter_tls`

## Getting Contract Information

### Contract Names

```typescript
const contractName = paylinkService.getContractNameForType("email")
// Returns: "sendToEmail"

const zkpContract = paylinkService.getContractNameForType("zkp_name")
// Returns: "zkpEscrow"

const twitterContract = paylinkService.getContractNameForType("twitter")
// Returns: "twitter_tls"
```

### Constructor Arguments

Different contracts have different constructor signatures. Use `getConstructorArgs()` to get the
correct arguments for each type:

```typescript
const args = {
  amount: 1000000n,
  hash: computedHash,
  token: tokenAddress,
  from_claimable: nowTimestamp,
  until_claimable: nowTimestamp + 86400n,
  registry_address: registryAddress, // Optional - not used by Twitter
}

// Email - includes registry_address
const emailArgs = paylinkService.getConstructorArgs("email", args)
// Returns: [amount, hash, token, registry_address, from_claimable, until_claimable]

// Name - includes registry_address
const nameArgs = paylinkService.getConstructorArgs("zkp_name", args)
// Returns: [amount, hash, token, registry_address, from_claimable, until_claimable]

// Twitter - NO registry_address
const twitterArgs = paylinkService.getConstructorArgs("twitter", args)
// Returns: [amount, hash, token, from_claimable, until_claimable]
```

**Why this matters:** Twitter zkTLS paylinks don't need a registry contract, so their constructor
only takes 5 arguments instead of 6. The processor handles this automatically.

## Claiming Paylinks

The `claimPaylink()` method orchestrates the claim process by routing to the appropriate child
service based on paylink type:

```typescript
import { PaylinkClaimParams } from "./paylink"

// Common claim parameters
const claimParams: PaylinkClaimParams = {
  secret: "0x123...",           // Contract secret
  senderAddress: "0xabc...",    // Original sender
  partialAddress: "0xdef...",   // Contract partial address
  tokenAddress: "0x789...",     // Token contract address
  recipient: recipientAccount,  // Account claiming the paylink
}

// Email claim - provide JWT proof
const emailProof = {
  jwtProof: {
    header: "...",
    payload: "...",
    signature: "...",
  },
}
const emailResult = await paylinkService.claimPaylink("email", claimParams, emailProof)
console.log("Email claim tx:", emailResult.txHash)

// Name claim - provide zkPassport proof
const nameProof = {
  proof: {
    committed_inputs: [...],
    // ... other zkPassport proof fields
  },
}
const nameResult = await paylinkService.claimPaylink("zkp_name", claimParams, nameProof)
console.log("Name claim tx:", nameResult.txHash)

// Twitter claim - provide zkTLS attestation
const twitterProof = {
  attestation: {
    publicKeyX: [...],
    publicKeyY: [...],
    hash: [...],
    signature: [...],
    requestUrl: [...],
    allowedUrl: [...],
    dataHash: [...],
    plainJsonResponse: [...],
    id: [...],
  },
}
const twitterResult = await paylinkService.claimPaylink("twitter", claimParams, twitterProof)
console.log("Twitter claim tx:", twitterResult.txHash)
```

### How It Works

1. **Orchestration**: PaylinkService routes the claim to the appropriate handler

   - Email → `PayToEmailService.claimPayment()`
   - Name → `ZKPEscrowService.claimPayment()`
   - Twitter → Direct contract interaction using zkTLS attestation helpers

2. **Proof Preparation**: Each processor's `prepareClaimInputs()` formats the proof data for the
   contract

   - Email processor encodes JWT into contract format
   - Name processor extracts proof inputs (removes `committed_inputs`)
   - Twitter processor formats zkTLS attestation data array

3. **Transaction**: The handler processes:
   - Contract registration with PXE
   - Token information fetching
   - Claim transaction execution
   - Result formatting

### Twitter zkTLS Claims

Twitter claims use the Primus Labs zkTLS attestation format. The attestation data is parsed using
helpers from `twitter/att_verifier_parsing`:

```typescript
import { parseHashingData, AttestationFile, ParseConfig } from "../twitter/att_verifier_parsing/src"

// Parse the raw attestation file
const config: ParseConfig = {
  maxResponseNum: 1,
  allowedUrls: ["https://api.x.com"],
}

const attestationFile: AttestationFile = /* ... from Primus Labs ... */
const parsedData = parseHashingData(attestationFile, config)

// Use parsed data for claim
const twitterProof = {
  attestation: {
    publicKeyX: parsedData.publicKeyX,
    publicKeyY: parsedData.publicKeyY,
    hash: parsedData.hash,
    signature: parsedData.signature,
    requestUrl: parsedData.requestUrls[0],
    allowedUrl: parsedData.allowedUrls[0],
    dataHash: parsedData.dataHashes[0],
    plainJsonResponse: parsedData.plainJsonResponses[0],
    id: parsedData.id,
  },
}

const result = await paylinkService.claimPaylink("twitter", claimParams, twitterProof)
```

## Using Processors Directly (Advanced)

If you need direct access to the processors:

```typescript
import { PaylinkProcessorFactory } from "./paylink"

// Get processor for a specific type
const emailProcessor = PaylinkProcessorFactory.create("email")
const hash = await emailProcessor.computeCommitmentHash("user@example.com")

// Check supported types
const types = PaylinkProcessorFactory.getSupportedTypes()
// Returns: ["email", "zkp_name", "twitter"]
```

## Architecture

```
PaylinkService
    ↓ delegates to
PaylinkProcessorFactory
    ↓ creates
EmailProcessor | NameProcessor | TwitterProcessor
```

Each processor implements:

- `computeCommitmentHash(input)` - Returns Fr (field element)
- `getContractName()` - Returns contract name
- `getConstructorArgs(args)` - Returns constructor arguments in correct order
- `prepareClaimInputs(proof)` - Formats proof for contract
- `getPaylinkType()` - Returns type identifier

## Benefits

✅ **Simple API** - Just pass the data you want to commit to ✅ **Type-specific logic** - Each
processor handles its own hashing ✅ **Correct constructor args** - Each processor knows its
contract signature ✅ **Easy to extend** - Add new types by creating new processors ✅ **No
validation overhead** - Just computes what you need
