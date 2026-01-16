## Security Improvements

### 1. **Rate Limiting** (per user address)

```typescript
interface RateLimitEntry {
  count: number
  windowStart: number
}

class RateLimiter {
  private limits: Map<string, RateLimitEntry> = new Map()

  constructor(
    private maxRequests: number = 10,
    private windowMs: number = 60_000, // 1 minute
  ) {}

  isAllowed(userAddress: string): boolean {
    const now = Date.now()
    const entry = this.limits.get(userAddress)

    if (!entry || now - entry.windowStart > this.windowMs) {
      this.limits.set(userAddress, { count: 1, windowStart: now })
      return true
    }

    if (entry.count >= this.maxRequests) {
      return false
    }

    entry.count++
    return true
  }
}
```

### 2. **Token Allowlist** (pre-register supported tokens)

```typescript
interface TokenConfig {
  address: AztecAddress
  minAmount: bigint
  maxAmount: bigint
  cooldownMs: number
}

private supportedTokens: Map<string, TokenConfig> = new Map()

async addSupportedToken(config: TokenConfig): Promise<void> {
  // Pre-register the token contract
  const instance = await this.wallet.node.getContract(config.address)
  if (!instance) throw new Error(`Token not found: ${config.address}`)

  const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.DAI)
  await this.wallet.pxe.registerContract({ instance, artifact })

  this.supportedTokens.set(config.address.toString(), config)
}

private validateToken(tokenAddress: AztecAddress, amount: bigint): void {
  const config = this.supportedTokens.get(tokenAddress.toString())
  if (!config) {
    throw new Error(`Token not supported: ${tokenAddress}`)
  }
  if (amount < config.minAmount) {
    throw new Error(`Amount below minimum: ${config.minAmount}`)
  }
  if (amount > config.maxAmount) {
    throw new Error(`Amount exceeds maximum: ${config.maxAmount}`)
  }
}
```

### 3. **Account Contract Class Verification**

```typescript
private allowedAccountClasses: Set<string> = new Set()

addAllowedAccountClass(classId: Fr): void {
  this.allowedAccountClasses.add(classId.toString())
}

private async validateAccountClass(userAddress: AztecAddress): Promise<void> {
  const instance = await this.wallet.node.getContract(userAddress)
  if (!instance) {
    throw new Error(`Account not found: ${userAddress}`)
  }

  if (!this.allowedAccountClasses.has(instance.currentContractClassId.toString())) {
    throw new Error(`Account class not supported: ${instance.currentContractClassId}`)
  }
}
```

### 4. **Public Balance Verification**

```typescript
private async validatePublicBalance(
  userAddress: AztecAddress,
  tokenAddress: AztecAddress,
  amount: bigint,
): Promise<void> {
  const tokenArtifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.DAI)
  const token = TokenContract.at(tokenAddress, tokenArtifact, this.wallet)

  const balance = await token.methods
    .balance_of_public(userAddress)
    .simulate({ from: userAddress })

  if (balance < amount) {
    throw new Error(`Insufficient public balance: ${balance} < ${amount}`)
  }
}
```

### 5. **Cooldown per User/Token**

```typescript
private lastShieldTime: Map<string, number> = new Map()

private getCooldownKey(user: AztecAddress, token: AztecAddress): string {
  return `${user.toString()}:${token.toString()}`
}

private validateCooldown(user: AztecAddress, token: AztecAddress, cooldownMs: number): void {
  const key = this.getCooldownKey(user, token)
  const lastTime = this.lastShieldTime.get(key)

  if (lastTime && Date.now() - lastTime < cooldownMs) {
    const remaining = cooldownMs - (Date.now() - lastTime)
    throw new Error(`Cooldown active. Try again in ${Math.ceil(remaining / 1000)}s`)
  }
}

private recordShield(user: AztecAddress, token: AztecAddress): void {
  this.lastShieldTime.set(this.getCooldownKey(user, token), Date.now())
}
```

## Efficiency Improvements

### 6. **Contract Registration Caching**

```typescript
private registeredContracts: Set<string> = new Set()

private async registerContractIfNeeded(
  address: AztecAddress,
  contractName: string,
): Promise<void> {
  const key = address.toString()
  if (this.registeredContracts.has(key)) return

  const instance = await this.wallet.node.getContract(address)
  if (!instance) throw new Error(`Contract not found: ${address}`)

  const artifact = await this.contractService.getArtifactForContract(contractName)
  await this.wallet.pxe.registerContract({ instance, artifact })

  this.registeredContracts.add(key)
}
```

### 7. **Request Queue with Concurrency Control**

```typescript
import PQueue from 'p-queue'

private queue = new PQueue({ concurrency: 3 }) // Process 3 at a time

async queueAutoShield(request: AutoShieldRequest): Promise<AutoShieldResponse> {
  return this.queue.add(() => this.processAutoShieldRequest(request))
}
```

## Additional Suggestions

| Category        | Improvement          | Description                                     |
| --------------- | -------------------- | ----------------------------------------------- |
| **Security**    | Request signing      | Require signed requests from authorized sources |
| **Security**    | IP allowlist         | Only accept requests from known admin IPs       |
| **Security**    | Max pending requests | Limit queue size to prevent memory exhaustion   |
| **Efficiency**  | Metrics/logging      | Track success rates, processing times           |
| **Efficiency**  | Health checks        | Monitor node connectivity, PXE status           |
| **Reliability** | Retry with backoff   | Auto-retry failed transactions                  |
| **Reliability** | Dead letter queue    | Store failed requests for manual review         |

## Proposed Updated Interface

```typescript
interface AutoShielderAdminConfig {
  // Rate limiting
  maxRequestsPerMinute: number

  // Token config
  supportedTokens: TokenConfig[]

  // Account restrictions
  allowedAccountClasses: Fr[]

  // Processing
  maxConcurrency: number
  maxQueueSize: number

  // Retry
  maxRetries: number
  retryDelayMs: number
}
```

Would you like me to switch to agent mode to implement any of these improvements?
