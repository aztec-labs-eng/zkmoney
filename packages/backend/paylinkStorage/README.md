# Paylink Storage Service

A secure backend service for storing encrypted paylink data with hash-based retrieval.

## Features

- **Encrypted Storage**: Stores AES-encrypted paylink data
- **Hash-based Retrieval**: Uses truncated SHA-256 hashes as lookup keys
- **Rate Limiting**: 100 requests per 15 minutes per IP
- **Disk Persistence**: Automatic data persistence to disk
- **CORS Enabled**: Supports cross-origin requests

## Installation

```bash
npm install
```

## Running the Service

```bash
# Development mode
npm start

# Or using the shell script
./run.sh
```

The service will start on port `5020` by default (configurable via `PORT` environment variable).

## API Endpoints

### Store Encrypted Paylink

**POST** `/paylink/store`

Store encrypted paylink data.

**Request Body:**
```json
{
  "hash": "a1b2c3d4e5f6...",
  "encryptedData": "base64EncodedEncryptedData..."
}
```

**Response:**
```json
{
  "success": true,
  "hash": "a1b2c3d4e5f6..."
}
```

### Retrieve Encrypted Paylink

**GET** `/paylink/:hash`

Retrieve encrypted paylink data by hash.

**Response:**
```json
{
  "encryptedData": "base64EncodedEncryptedData..."
}
```

## Testing

```bash
# Run all tests
npm test

# Run tests in watch mode
npm run test:watch
```

## Test Coverage

The service includes comprehensive tests for:

- **API Endpoints**: Store and retrieve operations
- **PaylinkStore**: In-memory storage with disk persistence
- **Rate Limiting**: Request throttling
- **Error Handling**: Invalid inputs, missing data, etc.
- **Data Persistence**: Large data, unicode, special characters

## Architecture

- **Express Server**: REST API with CORS and rate limiting
- **PaylinkStore**: Singleton storage class with Map-based storage
- **Disk Persistence**: JSON file-based persistence in `data/` directory
- **Rate Limiting**: IP-based rate limiting using express-rate-limit

### ⚠️ Tier divergence: dev (Express + filesystem) vs staging (Lambdas + DynamoDB)

Two parallel impls share the Zod validation layer (`src/validation/schemas.ts`) but fork the data plane:

| Tier      | Runtime                 | Storage                              | Source                                  |
| --------- | ----------------------- | ------------------------------------ | --------------------------------------- |
| `dev`     | Express container       | `src/paylinkStore.ts` → JSON on disk | `app.ts`, `src/routes/paylink.ts`       |
| `staging` | API Gateway + 2 Lambdas | DynamoDB (per-tier table)            | `src/lambda/{get,store}.ts`             |

**Drift risk**: any change to paylink semantics (TTL, hash format, schema, rate-limit) must land
in **both** `src/routes/paylink.ts` (or `src/paylinkStore.ts`) AND `src/lambda/{get,store}.ts`.
No shared `IPaylinkStore` interface; tests don't enforce parity.

## Environment Variables

- `PORT`: Server port (default: 5020)
- `PAYLINK_STORAGE_URL`: URL for the storage service (used by clients)

## Data Storage

Paylinks are stored in memory and persisted to disk at:
```
./data/paylinks.json
```

Each paylink entry contains:
- `encryptedData`: The encrypted paylink data
- `timestamp`: Creation timestamp

## Cleanup

The service supports automatic cleanup of old paylinks:

```typescript
// Cleanup paylinks older than 30 days
PaylinkStore.cleanupOldPaylinks(30 * 24 * 60 * 60 * 1000)
```

## Security Considerations

- All paylink data is stored in encrypted form
- Hash verification prevents tampering (client-side)
- AES keys never leave the client (URL fragment)
- Rate limiting prevents abuse
- CORS configured for specific origins (production)

## Development

```bash
# Build
npm run build

# Development with auto-recompile
npm run dev
```
