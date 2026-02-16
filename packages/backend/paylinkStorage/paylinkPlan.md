1. Backend Service (packages/backend/paylinkStorage/)

   Server Setup (similar to email-registry structure):

   - Create app.ts - Express app with CORS, rate limiting, JSON parsing
   - Create package.json - Dependencies: express, cors, express-rate-limit
   - Create run.sh - Startup script

   Storage Layer (src/paylinkStore.ts):

   - In-memory Map: hash -> { encryptedData: string, timestamp: number }
   - Persist to disk (JSON file in data/ directory)
   - Methods:
     - storePaylink(hash, encryptedData) - Store with hash as key
     - getPaylink(hash) - Retrieve encrypted data by hash
     - Optional: Cleanup old entries (configurable TTL)

   Routes (src/routes/paylink.ts):

   - POST /paylink/store - Accept encrypted data, compute hash, store, return hash
   - GET /paylink/:hash - Return encrypted data for given hash
   - Rate limiting: 100 requests per 15 minutes per IP

   2. Client-Side Updates (packages/aztec-contracts/src/services/PaylinkService.ts)

   Encryption/Decryption (using Aztec's AES libraries):

   - Add encryptPaylinkData(data, aesKey) - Use Aztec AES encryption
   - Add decryptPaylinkData(encryptedData, aesKey) - Use Aztec AES decryption
   - Add hashEncryptedData(encryptedData) - SHA-256 hash, truncate to 112 bits

   URL Generation:

   - Update generatePaymentLink() to: a. Generate random 128-bit AES key (using Aztec utilities) b.
     Encrypt paylink params with Aztec AES c. Hash encrypted data (truncate to 112 bits) d. Base58
     encode hash and AES key e. Send encrypted data to backend service f. Return URL:
     claim.zk.money/{base58Hash}#{base58AesKey}

   URL Parsing (new method):

   - Add parsePaylinkUrl(url) to: a. Extract hash and AES key from URL b. Fetch encrypted data from
     backend using hash c. Verify hash matches d. Decrypt using Aztec AES and key from URL fragment
     e. Return decoded paylink params

   3. Utilities

   Hash verification (client-side):

   - Verify H(encrypted_data) === hash_from_url before decryption

   Base58 encoding/decoding:

   - Add dependency or utility functions for base58
