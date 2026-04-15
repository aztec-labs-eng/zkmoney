# Obsidion Contract Upgradability

## Overview

The Obsidion wallet system implements comprehensive contract upgradeability across all major contracts, enabling bug fixes, feature additions, and protocol evolution without requiring full redeployment or user migration. This document describes the upgrade architecture, security model, and implementation patterns.

## Architecture

### Upgrade Mechanism

All upgradeable contracts in Obsidion use Aztec's native `ContractInstanceRegistry` protocol contract to manage upgrades. The upgrade process works by:

1. **Updating the Class ID** - The contract instance's class ID is updated to point to new contract code
2. **Preserving the Address** - The contract instance address remains unchanged
3. **Maintaining State** - Existing storage is preserved (state migration handled at application level)

### Contract Instance Registry

The upgrade mechanism leverages Aztec's protocol-level `ContractInstanceRegistry` contract located at `CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS`. This registry maintains the mapping between contract instances and their class IDs.

```noir
use contract_instance_registry::ContractInstanceRegistry;

fn upgrade_contract(new_contract_class_id: Field) {
    // Authorization check here

    self.enqueue(
        ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS)
            .update(ContractClassId::from_field(new_contract_class_id))
    );
}
```

## Access Control Patterns

### Pattern 1: Self-Upgrade (Account Contracts)

**Used by**: `ObsidionAccount`

Account contracts can only upgrade themselves. This prevents external parties from maliciously upgrading user accounts.

```noir
#[external("private")]
fn upgrade_contract(new_contract_class_id: Field) {
    assert(
        self.context.msg_sender().unwrap() == self.address,
        "only self can upgrade contract"
    );

    self.enqueue(
        ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS)
            .update(ContractClassId::from_field(new_contract_class_id)
    );
}
```

**Security**: Users control their own account upgrades through their authentication modules.

### Pattern 2: Admin-Gated (Module Contracts)

**Used by**: `EcdsaK256Module`, `WebauthnModule`, `MpkJwtRecoveryModule`

Module contracts use an admin pattern where only a designated admin address can perform upgrades.

```noir
#[storage]
struct Storage<Context> {
    admin: SinglePrivateImmutable<AddressNote, Context>,
    // ... other storage
}

#[external("private")]
#[initializer]
fn constructor() {
    let sender = self.context.msg_sender().unwrap();
    let note = AddressNote { address: sender };
    self.storage.admin.initialize(note).deliver(MessageDelivery.CONSTRAINED_ONCHAIN);
}

#[external("private")]
fn upgrade_contract(new_contract_class_id: Field) {
    let sender = self.context.msg_sender().unwrap();
    let note = self.storage.admin.get_note();
    assert(sender == note.address, "only admin can upgrade contract");

    self.enqueue(
        ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS)
            .update(ContractClassId::from_field(new_contract_class_id))
    );
}
```

**Security**: The admin is set during contract deployment and cannot be changed (private immutable).

### Pattern 3: Public Admin (Registry Contracts)

**Used by**: `EmailRegistry`, `IdentityRegistry`, `ObsidionDeployerFPC`

Registry contracts store admin in public storage and use public functions for upgrades.

```noir
#[storage]
struct Storage<Context> {
    config: PublicMutable<RecoveryConfig, Context>, // Contains admin field
    // ... other storage
}

#[external("public")]
fn upgrade_contract(new_contract_class_id: Field) {
    let sender = self.context.msg_sender().unwrap();
    let admin = self.storage.config.read().admin;
    assert(sender == admin, "only admin can upgrade contract");

    self.enqueue(
        ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS)
            .update(ContractClassId::from_field(new_contract_class_id))
    );
}
```

**Security**: Public storage allows anyone to verify the admin address. Admin can potentially be updated through other governance mechanisms.

## Upgradeable Contracts

### Account Layer

#### ObsidionAccount
- **Access Control**: Self-upgrade only
- **Upgrade Function**: `upgrade_contract(new_contract_class_id: Field)`
- **Dependencies**: `contract_instance_registry`, `recovery_authenticator`
- **Location**: `contracts/account/src/main.nr`

### Authentication Modules

#### EcdsaK256Module
- **Access Control**: Admin-gated (private)
- **Admin**: Set at deployment (immutable)
- **Constructor**: Initializes admin as deployer
- **Location**: `contracts/account_modules/auth/ecdsa-k256/src/main.nr`

#### WebauthnModule
- **Access Control**: Admin-gated (private)
- **Admin**: Set at deployment (immutable)
- **Constructor**: Initializes admin as deployer
- **Location**: `contracts/account_modules/auth/webauthn/src/main.nr`

### Recovery Modules

#### MpkJwtRecoveryModule
- **Access Control**: Admin-gated (public)
- **Admin**: From RecoveryConfig storage
- **Location**: `contracts/account_modules/recovery/mpkjwt/src/main.nr`

### Registry Contracts

#### EmailRegistry
- **Access Control**: Admin-gated (public)
- **Admin**: From config storage
- **Location**: `contracts/email_registry/src/main.nr`

#### IdentityRegistry
- **Access Control**: Admin-gated (public)
- **Admin**: From config storage
- **Location**: `contracts/identity_registry/src/main.nr`

### Fee Payment

#### ObsidionDeployerFPC
- **Access Control**: Admin-gated (public)
- **Admin**: From config storage
- **Critical**: Upgrades enable fee logic evolution
- **Location**: `contracts/obsidion_deployer_fpc/src/main.nr`

## Upgrade Detection & Class ID Caching

The `ContractService` automatically detects contract upgrades through class ID caching.

### Implementation

```typescript
// ContractService.ts

private async cacheClassId(contract: Contract, classId: Fr): Promise<void> {
    await setClassId(contract.address.toString(), classId.toString());
}

private async detectUpgrade(contract: Contract): Promise<boolean> {
    const cachedClassId = await getClassId(contract.address.toString());
    const currentClassId = await contract.getInstance().classId;

    if (cachedClassId && cachedClassId !== currentClassId.toString()) {
        // Upgrade detected!
        await this.cacheClassId(contract, currentClassId);
        return true;
    }

    return false;
}
```

### Storage Helpers

```typescript
// storage.ts

export async function getClassId(address: string): Promise<string | null> {
    // Retrieve cached class ID from persistent storage
}

export async function setClassId(address: string, classId: string): Promise<void> {
    // Store class ID in persistent storage
}

export async function deleteClassId(address: string): Promise<void> {
    // Remove cached class ID
}
```

### Benefits

- **Automatic Detection**: Service automatically detects when contracts are upgraded
- **State Reconciliation**: Can trigger state migration or re-initialization logic
- **Version Tracking**: Maintains historical class IDs for audit trails
- **User Notifications**: Can notify users when their contracts have been upgraded

## Address Registry Backend

The backend address registry service tracks contract versions across networks.

### Architecture

```
packages/backend/address-registry/
├── utils/
│   ├── contractRegistry.ts    # Core registry logic (207 lines)
│   ├── types.ts                # Type definitions (134 lines)
│   └── InputValidation.ts      # Input validation (8 additions)
├── routes/
│   └── registry.ts             # API endpoints (88 lines)
├── test/
│   └── registry.test.ts        # Test suite (203 lines)
├── deployed-contracts2.json    # Contract address database
└── serve.ts                    # Server setup
```

### API Endpoints

#### Get Contract Address

```http
GET /registry/:contractId/:version?
```

**Parameters**:
- `contractId`: Contract identifier (e.g., "ObsidionAccount")
- `version`: Optional version string (defaults to latest)

**Query Parameters**:
- `network`: Filter by network type (`mainnet` | `testnet` | `devnet`)

**Response**:
```json
{
  "contractId": "ObsidionAccount",
  "version": "1.0.0",
  "network": "devnet",
  "address": "0x1234...",
  "classId": "0xabcd..."
}
```

### Type System

```typescript
// utils/types.ts

type ContractVersion = string;
type NetworkType = 'mainnet' | 'testnet' | 'devnet';
type ContractIdentifier = string;

interface ContractEntry {
    contractId: ContractIdentifier;
    version: ContractVersion;
    network: NetworkType;
    address: string;
    classId: string;
    deployedAt?: number;
}
```

### Error Handling

The registry uses the `neverthrow` library for functional error handling:

```typescript
import { Result, ok, err } from 'neverthrow';

function getContractAddress(
    contractId: string,
    version?: string
): Result<ContractEntry, Error> {
    // Returns Result type for safe error handling
    if (!contractExists(contractId)) {
        return err(new Error(`Contract ${contractId} not found`));
    }

    return ok(contractEntry);
}
```

## Upgrade Process

### Step 1: Deploy New Contract Class

Deploy the new contract code to get a new class ID:

```typescript
const newContractClass = await deployContractClass(
    wallet,
    UpdatedContractArtifact
);
const newClassId = newContractClass.id;
```

### Step 2: Call Upgrade Function

Invoke the upgrade function with appropriate authorization:

```typescript
// For self-upgrade (Account contracts)
const tx = await account.methods
    .upgrade_contract(newClassId.toField())
    .send();
await tx.wait();

// For admin-gated contracts
const tx = await adminWallet.methods
    .upgrade_contract(newClassId.toField())
    .send();
await tx.wait();
```

### Step 3: Verify Upgrade

Check that the instance now points to the new class:

```typescript
const instance = await wallet.getContractInstance(contractAddress);
assert(instance.classId.equals(newClassId), "Upgrade failed");
```

### Step 4: State Migration (if needed)

If storage layout changes, migrate state:

```typescript
// Read old state
const oldData = await oldContract.methods.get_data().view();

// Write to new contract (same address, new class)
const tx = await newContract.methods
    .migrate_data(oldData)
    .send();
await tx.wait();
```

## State Migration Considerations

### Compatible Changes

These changes do NOT require state migration:
- Adding new functions
- Adding new storage variables (appended)
- Modifying function logic (same storage layout)

### Incompatible Changes

These changes REQUIRE state migration:
- Changing storage variable types
- Reordering storage variables
- Removing storage variables
- Changing storage variable semantics

### Migration Strategies

#### 1. Multi-Step Migration

For complex migrations, use a multi-step process:

```noir
#[external("private")]
fn migrate_step_1() {
    // Migrate first batch of data
}

#[external("private")]
fn migrate_step_2() {
    // Migrate second batch of data
}
```

#### 2. Shadow Storage

Maintain old and new storage simultaneously:

```noir
#[storage]
struct Storage<Context> {
    old_data: Map<Field, OldType, Context>,
    new_data: Map<Field, NewType, Context>,
    migration_complete: PublicMutable<bool, Context>,
}
```

#### 3. Lazy Migration

Migrate data on-demand as users interact:

```noir
#[external("private")]
fn get_data(key: Field) -> NewType {
    if (!is_migrated(key)) {
        migrate_single_entry(key);
    }
    self.storage.new_data.at(key).read()
}
```

## Security Considerations

### Threat Model

1. **Malicious Upgrade**: Attacker upgrades contract to steal funds
   - **Mitigation**: Access control (self/admin only)

2. **Upgrade to Vulnerable Code**: Admin accidentally deploys buggy code
   - **Mitigation**: Comprehensive testing, staged rollouts

3. **State Corruption**: Upgrade breaks storage layout
   - **Mitigation**: State migration validation, compatibility checks

4. **Unauthorized Admin**: Admin key compromised
   - **Mitigation**: Multi-sig admin (future work), timelock mechanisms

### Best Practices

1. **Test Extensively**: All upgrade scenarios must be tested
2. **Audit New Code**: Security review before production upgrades
3. **Staged Rollout**: Test on devnet → testnet → mainnet
4. **State Validation**: Verify state integrity after upgrades
5. **Rollback Plan**: Maintain ability to revert if issues arise
6. **User Communication**: Notify users before major upgrades

### Audit Checklist

- [ ] Access control properly enforced
- [ ] Storage layout compatibility verified
- [ ] State migration tested (if applicable)
- [ ] All upgrade paths tested
- [ ] Class ID correctly updated
- [ ] Events emitted for upgrade tracking
- [ ] Documentation updated

## Testing

### Unit Tests

Test individual upgrade functions:

```typescript
// test/contractService/upgradeContract.test.ts (444 lines)
describe('ContractService Upgrades', () => {
    it('should detect class ID changes', async () => {
        // Test class ID caching and upgrade detection
    });

    it('should cache class IDs correctly', async () => {
        // Test storage operations
    });
});
```

### Integration Tests

Test full upgrade flows:

```typescript
// test/upgdrade/obsidionDeployerUpgrade.test.ts (184 lines)
describe('Deployer Upgrades', () => {
    it('should upgrade deployer contract', async () => {
        // Test deployer upgrade process
    });

    it('should validate admin permissions', async () => {
        // Test access control
    });
});

// test/upgdrade/zkPassportUpgrade.test.ts (243 lines)
describe('ZK Passport Upgrades', () => {
    it('should upgrade identity contracts', async () => {
        // Test identity contract upgrades
    });

    it('should migrate state correctly', async () => {
        // Test state migration
    });
});
```

### Test Coverage

- ✅ Class ID caching verification
- ✅ Upgrade detection logic
- ✅ Authorization validation
- ✅ State migration scenarios
- ✅ Rollback procedures
- ✅ Multi-contract upgrades
- ✅ Network compatibility

## Future Enhancements

### Planned Features

1. **Multi-Sig Admin**: Require multiple signatures for upgrades
2. **Timelock Mechanisms**: Delay between upgrade proposal and execution
3. **Upgrade Proposals**: On-chain governance for upgrade decisions
4. **Automatic Rollback**: Revert on detected anomalies
5. **Version Metadata**: Store version strings on-chain
6. **Upgrade Events**: Emit events for off-chain indexing

### Research Areas

1. **Cross-Contract Upgrade Coordination**: Atomic multi-contract upgrades
2. **State Migration Automation**: Tools to auto-generate migration code
3. **Upgrade Simulation**: Test upgrades without committing
4. **Versioned ABIs**: Maintain compatibility across versions

## References

### Aztec Protocol
- [Contract Upgrades Documentation](https://docs.aztec.network)
- [Contract Instance Registry](https://github.com/AztecProtocol/aztec-packages/tree/main/noir-projects/noir-contracts/contracts/protocol/contract_instance_registry)

### Related Documentation
- [Private State Security Analysis](./private-state-security-analysis.md)
- [Module Architecture](./module-architecture.md)
- [Account Contract Design](./account-contract-design.md)

### Code Locations
- Account upgrades: `contracts/account/src/main.nr:80-84`
- Module upgrades: `contracts/account_modules/auth/ecdsa-k256/src/main.nr:47-57`
- ContractService: `src/services/contractService/ContractService.ts`
- Registry backend: `packages/backend/address-registry/`

## Changelog

### PR #191 - Initial Upgradability Implementation

**Contracts Made Upgradeable**:
- ObsidionAccount (self-upgrade)
- EcdsaK256Module (admin-gated)
- WebauthnModule (admin-gated)
- MpkJwtRecoveryModule (admin-gated)
- EmailRegistry (admin-gated)
- IdentityRegistry (admin-gated)
- ObsidionDeployerFPC (admin-gated)

**Backend Changes**:
- ContractService class ID caching (193 additions)
- Address registry service (632 new lines)
- Storage helpers (23 additions)

**Test Coverage**:
- 891 lines of upgrade tests
- 3 comprehensive test suites
- Integration and unit tests

**Statistics**:
- 40 files changed
- +3,003 insertions
- -503 deletions

---

*Last Updated: January 14, 2026*
*Branch: `ch/upgradeable`*
*PR: #191*