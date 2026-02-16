# @aztec/note-processor

Private note message processor for Aztec - decrypts and decodes private note messages outside of Noir circuits.

## Overview

This package provides TypeScript/Rust implementations of the private note message processing logic that is typically executed in Noir circuits. By moving this processing outside of circuits, it enables more efficient note discovery and decoding.

The implementation mirrors the Noir code in `aztec-nr/aztec/src/messages/discovery/process_message.nr` and related files.

## Features

- **AES-128-CBC Decryption**: Decrypt private note messages using ECDH-derived keys
- **Poseidon2 Key Derivation**: Derive AES keys from ECDH shared secrets using Poseidon2 hashing
- **Message Decoding**: Extract note metadata (owner, storage slot, randomness) and packed note content
- **Type-Safe**: Fully typed interfaces for all data structures

## Installation

```bash
npm install @aztec/note-processor
```

## Usage

### Basic Usage

```typescript
import { PrivateNoteProcessor } from '@aztec/note-processor';
import { Fr } from '@aztec/foundation/curves/bn254';
import { AztecAddress } from '@aztec/stdlib/aztec-address';

// Create processor instance
const processor = new PrivateNoteProcessor();

// Process an encrypted message
const ciphertext: Fr[] = [...]; // 17 fields from the blockchain
const recipient: AztecAddress = AztecAddress.fromString('0x...');

const noteData = await processor.processMessage(ciphertext, recipient);

if (noteData) {
  console.log('Note Type ID:', noteData.noteTypeId);
  console.log('Owner:', noteData.owner.toString());
  console.log('Storage Slot:', noteData.storageSlot.toString());
  console.log('Randomness:', noteData.randomness.toString());
  console.log('Packed Note:', noteData.packedNote.map(f => f.toString()));
} else {
  console.log('Failed to decrypt message (not intended for this recipient)');
}
```

### Advanced Usage

You can also use individual utilities:

```typescript
import {
  deriveAesKeysFromSharedSecret,
  fieldsToBytes,
  bytesToFields,
  decodeExpandedMetadata,
} from '@aztec/note-processor';
import { Point } from '@aztec/foundation/curves/grumpkin';

// Derive AES keys from a shared secret
const sharedSecret: Point = ...; // ECDH shared secret
const keys = await deriveAesKeysFromSharedSecret(sharedSecret);
console.log('Body Key:', keys.bodySym);
console.log('Body IV:', keys.bodyIv);

// Convert between fields and bytes
const fields: Fr[] = [...];
const bytes = fieldsToBytes(fields); // 31 bytes per field
const backToFields = bytesToFields(bytes); // 32 bytes per field

// Decode expanded metadata
const metadata: Fr = ...;
const [msgTypeId, noteTypeId] = decodeExpandedMetadata(metadata);
```

## Architecture

### Class: `PrivateNoteProcessor`

Main class for processing private note messages.

**Methods:**
- `processMessage(ciphertext: Fr[], recipient: AztecAddress): Promise<PrivateNoteData | null>`
  - Decrypt and decode a private note message
  - Returns `null` if decryption fails (e.g., wrong recipient or invalid ciphertext)

### Utility Functions

**Cryptography:**
- `deriveAesKeysFromSharedSecret(sharedSecret: Point): Promise<AesKeys>`
  - Derives two pairs of (key, IV) for AES-128-CBC from an ECDH shared secret
  - Uses Poseidon2 hashing with domain separation

**Encoding:**
- `fieldsToBytes(fields: Fr[]): Uint8Array`
  - Converts fields to bytes (31 bytes per field, as used by Noir's `bytes_to_fields`)
- `bytesToFields(bytes: Uint8Array): Fr[]`
  - Converts bytes to fields (32 bytes per field, as used by Noir's `fields_to_bytes`)
- `decodeExpandedMetadata(metadata: Fr): [bigint, bigint]`
  - Decodes the packed metadata field into message type ID and note type ID

## Data Types

### `PrivateNoteData`

```typescript
interface PrivateNoteData {
  noteTypeId: bigint;      // Type ID of the note
  owner: AztecAddress;     // Owner address
  storageSlot: Fr;         // Storage slot
  randomness: Fr;          // Random value for encryption/hashing
  packedNote: Fr[];        // Packed note content
}
```

### `AesKeys`

```typescript
interface AesKeys {
  bodySym: Uint8Array;     // 128-bit key for body
  bodyIv: Uint8Array;      // 128-bit IV for body
  headerSym: Uint8Array;   // 128-bit key for header
  headerIv: Uint8Array;    // 128-bit IV for header
}
```

## Constants

All constants from the Noir implementation are exported:

```typescript
import {
  MESSAGE_CIPHERTEXT_LEN,           // 17 fields
  MESSAGE_PLAINTEXT_LEN,            // 14 fields
  PRIVATE_NOTE_MSG_TYPE_ID,         // 0
  HEADER_CIPHERTEXT_SIZE_IN_BYTES,  // 16 bytes
  // ... and more
} from '@aztec/note-processor';
```

## Implementation Notes

### Encryption/Decryption Flow

1. **Ephemeral Key Recovery**: Extract ephemeral public key from ciphertext (x-coordinate + sign bit)
2. **ECDH**: Derive shared secret using recipient's secret key and ephemeral public key
3. **Key Derivation**: Use Poseidon2 to derive two pairs of AES keys from shared secret
4. **Header Decryption**: Decrypt 16-byte header to get body ciphertext length
5. **Body Decryption**: Decrypt body ciphertext using length from header
6. **Field Conversion**: Convert decrypted bytes back to fields

### Security Considerations

The AES key derivation using Poseidon2 is safe when:
- The ephemeral secret key is randomly generated
- The recipient's address secret key is properly derived (ivsk + poseidon2(stuff))

See `aes128.nr:42-80` for detailed security discussion.

### Field/Byte Encoding

- **`fieldsToBytes`**: Extracts 31 bytes per field (matches Noir's `bytes_to_fields`)
- **`bytesToFields`**: Packs 32 bytes per field (matches Noir's `fields_to_bytes`)

Note the asymmetry: this is intentional and matches the Noir implementation.

## Testing

```bash
npm test
```

Tests cover:
- Input validation
- Field/byte encoding round-trips
- Metadata encoding/decoding
- Error handling for invalid inputs

## Comparison with Noir Implementation

This TypeScript implementation mirrors the Noir code structure:

| Noir File | TypeScript File | Purpose |
|-----------|----------------|---------|
| `process_message.nr` | `private_note_processor.ts` | Main processing logic |
| `aes128.nr` | `crypto_utils.ts` | AES key derivation |
| `encoding.nr` | `encoding_utils.ts` | Field/byte conversions |
| `msg_type.nr` | `constants.ts` | Message type constants |
| `private_notes.nr` | `private_note_processor.ts` | Note decoding |

## License

MIT OR Apache-2.0

## Contributing

Contributions are welcome! Please ensure:
- All tests pass
- Code follows the existing style
- New features include tests and documentation
