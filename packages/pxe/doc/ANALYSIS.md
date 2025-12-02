# PXE Performance Analysis

Detailed breakdown of actual transaction performance and bottlenecks.

---

## 📊 Actual Transaction Breakdown

**Transaction Type:** Private token transfer  
**Date:** 2025-11-30  
**Internet Speed:** ~30Mbps  
**Total Time:** 25,437ms (latest run with comprehensive logging)

### Complete Call Hierarchy

```
Total: 25,437ms (100%)

├─ Sync: 1,027ms (4.0%)
│
├─ Private Execution: 16,031ms (63.0%) ⚠️ ORACLE CALLBACKS DOMINATE!
│  │
│  ├─ pxe.executePrivate() → ContractFunctionSimulator.run()
│  │
│  ├─ Setup: 1,140ms (7.1% of execution)
│  │  ├─ getAnchorBlockHeader: 1ms
│  │  ├─ verifyCurrentClassId: 1,010ms ⚠️
│  │  │  ├─ getPublicStorageAt #1: 334ms (Node RPC)
│  │  │  ├─ getPublicStorageAt #2: 340ms (Node RPC)
│  │  │  └─ getPublicStorageAt #3: 333ms (Node RPC)
│  │  ├─ getFunctionArtifact: 129ms (DB)
│  │  │  ├─ getContractArtifact #1: 80ms (IndexedDB)
│  │  │  └─ getContractArtifact #2: 89ms (IndexedDB, DUPLICATE!) ⚠️
│  │
│  ├─ executePrivateFunction (TOP-LEVEL): 14,889ms (92.9% of execution) 🔥
│  │  │
│  │  ├─ ObsidionAccount:entrypoint (WASM + nested calls): 14,847ms
│  │  │  │
│  │  │  ├─ getContractArtifact #3: 52ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │
│  │  │  ├─ Oracle: utilityFetchTaggedLogs: 736ms
│  │  │  │  ├─ getContractArtifact #4: 87ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │  ├─ syncTaggedLogs: 730ms (99.2%)
│  │  │  │  │  ├─ Setup: 42ms
│  │  │  │  │  ├─ Get secrets: 19ms
│  │  │  │  │  ├─ Compute tags: 7ms
│  │  │  │  │  ├─ Fetch logs (Node RPC): 661ms
│  │  │  │  │  ├─ Store logs (DB): 0ms
│  │  │  │  │  └─ Store indexes (DB): 0ms
│  │  │  │  └─ syncNoteNullifiers: 6ms (0.8%)
│  │  │  │
│  │  │  ├─ Oracle: utilityValidateEnqueuedNotesAndEvents: 4ms
│  │  │  │
│  │  │  ├─ Oracle: privateCallPrivateFunction → DevModule:validate_stateless: 1,871ms
│  │  │  │  │
│  │  │  │  ├─ verifyCurrentClassId: 992ms ⚠️
│  │  │  │  │  ├─ getPublicStorageAt #1: 327ms (Node RPC)
│  │  │  │  │  ├─ getPublicStorageAt #2: 330ms (Node RPC)
│  │  │  │  │  └─ getPublicStorageAt #3: ~330ms (implied)
│  │  │  │  │
│  │  │  │  ├─ getFunctionArtifact: 110ms (DB)
│  │  │  │  │  ├─ getContractArtifact #5 (DevModule): 79ms (IndexedDB)
│  │  │  │  │  ├─ getContractArtifact #6 (DevModule): 63ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │  │  └─ getContractArtifact #7 (DevModule): 41ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │  ├─ deriveCallContext: 1ms
│  │  │  │  │
│  │  │  │  └─ executePrivateFunction (NESTED): 768ms
│  │  │  │     ├─ DevModule:validate_stateless (WASM): 732ms
│  │  │  │     │  ├─ getContractArtifact #8 (DevModule): 63ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │     │  ├─ Oracle: utilityFetchTaggedLogs: 704ms
│  │  │  │     │  │  ├─ syncTaggedLogs: 700ms
│  │  │  │     │  │  └─ syncNoteNullifiers: 4ms
│  │  │  │     │  ├─ Oracle: utilityValidateEnqueuedNotesAndEvents: 4ms
│  │  │  │     │  └─ Pure WASM: ~24ms (3.3%)
│  │  │  │     └─ Post-processing: ~36ms
│  │  │  │
│  │  │  ├─ Oracle: privateCallPrivateFunction → ObsidionDeployerFPC:fee_entrypoint_private: 3,307ms
│  │  │  │  │
│  │  │  │  ├─ verifyCurrentClassId: 1,003ms ⚠️
│  │  │  │  │  ├─ getPublicStorageAt #1: 330ms (Node RPC)
│  │  │  │  │  ├─ getPublicStorageAt #2: 329ms (Node RPC)
│  │  │  │  │  └─ getPublicStorageAt #3: 336ms (Node RPC)
│  │  │  │  │
│  │  │  │  ├─ getFunctionArtifact: 111ms (DB)
│  │  │  │  │  ├─ getContractArtifact #9 (FPC): 99ms (IndexedDB)
│  │  │  │  │  ├─ getContractArtifact #10 (FPC): 63ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │  │  └─ getContractArtifact #11 (FPC): 63ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │  ├─ deriveCallContext: 0ms
│  │  │  │  │
│  │  │  │  └─ executePrivateFunction (NESTED): 2,193ms
│  │  │  │     ├─ ObsidionDeployerFPC:fee_entrypoint_private (WASM): 2,158ms
│  │  │  │     │  ├─ getContractArtifact #12 (FPC): 44ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │  │     │  ├─ Oracle: utilityFetchTaggedLogs: 1,732ms
│  │  │  │     │  │  ├─ syncTaggedLogs: 1,397ms (80.7%)
│  │  │  │     │  │  │  ├─ Setup: 30ms
│  │  │  │     │  │  │  ├─ Get secrets: 18ms
│  │  │  │     │  │  │  ├─ Compute tags: 12ms
│  │  │  │     │  │  │  ├─ Fetch logs (Node RPC): 993ms
│  │  │  │     │  │  │  ├─ Store logs (DB): 339ms (1 sequential call)
│  │  │  │     │  │  │  │  └─ getTxEffect: 329ms + appendToCapsuleArray: 10ms
│  │  │  │     │  │  │  └─ Store indexes (DB): 2ms
│  │  │  │     │  │  └─ syncNoteNullifiers: 335ms (19.3%)
│  │  │  │     │  │     ├─ Setup: 5ms
│  │  │  │     │  │     ├─ Batch prep: 0ms
│  │  │  │     │  │     ├─ findLeavesIndexes (Node RPC): 329ms
│  │  │  │     │  │     └─ Apply nullifiers (DB): 1ms
│  │  │  │     │  ├─ Oracle: utilityValidateEnqueuedNotesAndEvents: 364ms
│  │  │  │     │  └─ Pure WASM: ~62ms (2.9%)
│  │  │  │     └─ Post-processing: ~35ms
│  │  │  │
│  │  │  └─ Oracle: privateCallPrivateFunction → Token:transfer_private_to_private: 8,644ms 🚨 BOTTLENECK!
│  │  │     │
│  │  │     ├─ verifyCurrentClassId: 987ms ⚠️
│  │  │     │  ├─ getPublicStorageAt #1: 330ms (Node RPC)
│  │  │     │  ├─ getPublicStorageAt #2: 326ms (Node RPC)
│  │  │     │  └─ getPublicStorageAt #3: ~330ms (implied)
│  │  │     │
│  │  │     ├─ getFunctionArtifact: 350ms (DB)
│  │  │     │  ├─ getContractArtifact #13 (Token): 264ms (IndexedDB) ⚠️ LARGE!
│  │  │     │  ├─ getContractArtifact #14 (Token): 223ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │     │  └─ getContractArtifact #15 (Token): 224ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │     ├─ deriveCallContext: 0ms
│  │  │     │
│  │  │     └─ executePrivateFunction (NESTED): 7,307ms 🔥
│  │  │        ├─ Token:transfer_private_to_private (WASM): 7,153ms
│  │  │        │  ├─ getContractArtifact #16 (Token): 228ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │        │  ├─ getContractArtifact #17 (Token): 266ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │        │  ├─ getContractArtifact #18 (Token): 347ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │        │  ├─ getContractArtifact #19 (Token): 292ms (IndexedDB, DUPLICATE!) ⚠️
│  │  │        │  │  ⚠️ 7 Token reads = 1,844ms (11.5% of execution time!)
│  │  │        │  │
│  │  │        │  ├─ Oracle: utilityFetchTaggedLogs: 5,302ms (72.4% oracle!) ← THE BOTTLENECK
│  │  │        │  │  ├─ syncTaggedLogs: 4,970ms (93.7%)
│  │  │        │  │  │  ├─ Setup: 140ms
│  │  │        │  │  │  ├─ Get secrets: 14ms
│  │  │        │  │  │  ├─ Compute tags: 11ms
│  │  │        │  │  │  ├─ Fetch logs (Node RPC): 1,042ms
│  │  │        │  │  │  ├─ Store logs (DB): 3,761ms ⚠️ 11 SEQUENTIAL calls!
│  │  │        │  │  │  │  ├─ getTxEffect #1: 344ms + appendToCapsuleArray: 9ms
│  │  │        │  │  │  │  ├─ getTxEffect #2: 331ms + appendToCapsuleArray: 7ms
│  │  │        │  │  │  │  ├─ getTxEffect #3: 341ms + appendToCapsuleArray: 4ms
│  │  │        │  │  │  │  ├─ getTxEffect #4: 328ms + appendToCapsuleArray: 4ms
│  │  │        │  │  │  │  ├─ getTxEffect #5: 342ms + appendToCapsuleArray: 4ms
│  │  │        │  │  │  │  ├─ getTxEffect #6: 336ms + appendToCapsuleArray: 3ms
│  │  │        │  │  │  │  ├─ getTxEffect #7: 338ms + appendToCapsuleArray: 3ms
│  │  │        │  │  │  │  ├─ getTxEffect #8: 338ms + appendToCapsuleArray: 3ms
│  │  │        │  │  │  │  ├─ getTxEffect #9: 337ms + appendToCapsuleArray: 4ms
│  │  │        │  │  │  │  ├─ getTxEffect #10: 337ms + appendToCapsuleArray: 3ms
│  │  │        │  │  │  │  └─ getTxEffect #11: 335ms + appendToCapsuleArray: 3ms
│  │  │        │  │  │  │  = 11 × ~340ms = 3,740ms SEQUENTIAL! 🔥
│  │  │        │  │  │  └─ Store indexes (DB): 1ms
│  │  │        │  │  └─ syncNoteNullifiers: 332ms (6.3%)
│  │  │        │  │     ├─ Setup: 4ms
│  │  │        │  │     ├─ Batch prep: 0ms
│  │  │        │  │     ├─ findLeavesIndexes (Node RPC): 328ms
│  │  │        │  │     └─ Apply nullifiers (DB): 0ms
│  │  │        │  ├─ Oracle: utilityValidateEnqueuedNotesAndEvents: 412ms
│  │  │        │  └─ Pure WASM: ~1,439ms (20.1%)
│  │  │        └─ Post-processing: ~154ms
│  │  │
│  │  └─ Post-processing (all functions): minimal
│  │
│  └─ Teardown: 0.135ms
│
└─ Witness Generation: 8,379ms (33.0%)
   ├─ createPrivateCallData (4×): 6,065ms (72.4%)
   │  │
   │  ├─ getContractArtifact calls (12 total): 1,263ms ⚠️ (ALL DUPLICATES!)
   │  │  ├─ ObsidionAccount: 72ms + 85ms + 79ms = 236ms (3 calls)
   │  │  ├─ DevModule: 49ms + 60ms + 44ms = 153ms (3 calls)
   │  │  ├─ ObsidionDeployerFPC: 55ms + 71ms + 46ms = 172ms (3 calls)
   │  │  └─ Token: 200ms + 266ms + 236ms = 702ms (3 calls) ⚠️
   │  │     💡 With caching: 1,263ms → 0ms (all cache hits!)
   │  │
   │  ├─ getUpdatedClassIdHints: 5,169ms ⚠️ (Node RPC, 20.3% of total!)
   │  │  │
   │  │  ├─ Call 1: 1,293ms
   │  │  │  ├─ getContractUpdateSlots: 1ms
   │  │  │  ├─ computePublicDataTreeLeafSlot: 0ms
   │  │  │  ├─ getPublicDataWitness (Node RPC): 320ms (24.7%)
   │  │  │  ├─ readFromTree (3× getPublicStorageAt): 971ms (75.1%) 🔥
   │  │  │  └─ construct result: 1ms
   │  │  │
   │  │  ├─ Call 2: 1,288ms
   │  │  │  ├─ getContractUpdateSlots: 1ms
   │  │  │  ├─ computePublicDataTreeLeafSlot: 0ms
   │  │  │  ├─ getPublicDataWitness (Node RPC): 327ms (25.4%)
   │  │  │  ├─ readFromTree (3× getPublicStorageAt): 960ms (74.5%) 🔥
   │  │  │  └─ construct result: 0ms
   │  │  │
   │  │  ├─ Call 3: 1,304ms
   │  │  │  ├─ getContractUpdateSlots: 0ms
   │  │  │  ├─ computePublicDataTreeLeafSlot: 0ms
   │  │  │  ├─ getPublicDataWitness (Node RPC): 331ms (25.4%)
   │  │  │  ├─ readFromTree (3× getPublicStorageAt): 971ms (74.5%) 🔥
   │  │  │  └─ construct result: 1ms
   │  │  │
   │  │  ├─ Call 4: 1,284ms
   │  │  │  ├─ getContractUpdateSlots: 0ms
   │  │  │  ├─ computePublicDataTreeLeafSlot: 0ms
   │  │  │  ├─ getPublicDataWitness (Node RPC): 325ms (25.3%)
   │  │  │  ├─ readFromTree (3× getPublicStorageAt): 958ms (74.6%) 🔥
   │  │  │  └─ construct result: 0ms
   │  │  │
   │  │  └─ BREAKDOWN SUMMARY:
   │  │     ├─ Total: 5,169ms (100%)
   │  │     ├─ readFromTree (12× getPublicStorageAt): 3,860ms (74.7%) ⚠️
   │  │     ├─ getPublicDataWitness (4× Node RPC): 1,303ms (25.2%)
   │  │     └─ Other (compute slots, construct): 6ms (0.1%)
   │  │
   │  ├─ getFunctionMembershipWitness: 417ms ✅ FULLY ANALYZED
   │  │  │
   │  │  ├─ Call 1: 66ms
   │  │  │  ├─ getPrivateFunctionTreeForClassId: 64ms (97.0%)
   │  │  │  │  ├─ getContractArtifact (DB): 52ms (78.8%)
   │  │  │  │  └─ PrivateFunctionsTree.create: 12ms (18.2%)
   │  │  │  └─ tree.getFunctionMembershipWitness: 1ms (1.5%)
   │  │  │     ├─ find function: 0ms
   │  │  │     ├─ computePrivateFunctionLeaf: 0ms
   │  │  │     ├─ getTree (computePrivateFunctionsTree): 1ms
   │  │  │     ├─ getIndex + getSiblingPath: 0ms
   │  │  │     └─ construct MembershipWitness: 0ms
   │  │  │
   │  │  ├─ Call 2: 49ms
   │  │  │  ├─ getPrivateFunctionTreeForClassId: 47ms (95.9%)
   │  │  │  │  ├─ getContractArtifact (DB): 37ms (75.5%)
   │  │  │  │  └─ PrivateFunctionsTree.create: 10ms (20.4%)
   │  │  │  └─ tree.getFunctionMembershipWitness: 2ms (4.1%)
   │  │  │
   │  │  ├─ Call 3: 50ms
   │  │  │  ├─ getPrivateFunctionTreeForClassId: 47ms (94.0%)
   │  │  │  │  ├─ getContractArtifact (DB): 37ms (74.0%)
   │  │  │  │  └─ PrivateFunctionsTree.create: 10ms (20.0%)
   │  │  │  └─ tree.getFunctionMembershipWitness: 2ms (4.0%)
   │  │  │
   │  │  ├─ Call 4: 252ms (Token - larger contract!)
   │  │  │  ├─ getPrivateFunctionTreeForClassId: 249ms (98.8%)
   │  │  │  │  ├─ getContractArtifact (DB): 208ms (82.5%) ⚠️ SLOW!
   │  │  │  │  └─ PrivateFunctionsTree.create: 41ms (16.3%)
   │  │  │  └─ tree.getFunctionMembershipWitness: 3ms (1.2%)
   │  │  │     └─ getTree (computePrivateFunctionsTree): 3ms
   │  │  │
   │  │  └─ BREAKDOWN SUMMARY:
   │  │     ├─ Total: 417ms (100%)
   │  │     ├─ getContractArtifact (DB): 334ms (80.1%) ⚠️ BOTTLENECK!
   │  │     ├─ PrivateFunctionsTree.create: 73ms (17.5%)
   │  │     ├─ computePrivateFunctionsTree: 5ms (1.2%)
   │  │     └─ tree operations: 5ms (1.2%)
   │  │
   │  └─ getContractClassIdPreimage: 702ms ✅ FULLY ANALYZED
   │     │
   │     ├─ Call 1: 126ms
   │     │  ├─ getContractClass: 126ms (100%)
   │     │  │  ├─ getContractArtifact (DB): 75ms (59.5%)
   │     │  │  └─ getContractClassFromArtifact: 1ms (0.8%)
   │     │  └─ computeContractClassIdPreimage: 0ms
   │     │
   │     ├─ Call 2: 75ms
   │     │  ├─ getContractClass: 75ms (100%)
   │     │  │  ├─ getContractArtifact (DB): 38ms (50.7%)
   │     │  │  └─ getContractClassFromArtifact: 0ms
   │     │  └─ computeContractClassIdPreimage: 0ms
   │     │
   │     ├─ Call 3: 71ms
   │     │  ├─ getContractClass: 71ms (100%)
   │     │  │  ├─ getContractArtifact (DB): 36ms (50.7%)
   │     │  │  └─ getContractClassFromArtifact: 0ms
   │     │  └─ computeContractClassIdPreimage: 0ms
   │     │
   │     ├─ Call 4: 430ms (Token - larger contract!)
   │     │  ├─ getContractClass: 430ms (100%)
   │     │  │  ├─ getContractArtifact (DB): 217ms (50.5%) ⚠️ SLOW!
   │     │  │  └─ getContractClassFromArtifact: 2ms (0.5%)
   │     │  └─ computeContractClassIdPreimage: 0ms
   │     │
   │     └─ BREAKDOWN SUMMARY:
   │        ├─ Total: 702ms (100%)
   │        ├─ getContractArtifact (DB): 366ms (52.1%) ⚠️ BOTTLENECK!
   │        ├─ getContractClassFromArtifact: 3ms (0.4%)
   │        └─ computeContractClassIdPreimage: 0ms
   ├─ resetBuilder.build: 1,004ms (12.0%) ✅ ANALYZED & PARALLELIZABLE
   │  ├─ findPrivateKernelResetDimensions: 0ms
   │  ├─ getVkMembershipWitness: 0ms (cached in node)
   │  ├─ reduceReadRequestActions: 0ms
   │  └─ All hints generation: 1,003ms ⚠️ (100% of resetBuilder, sequential!)
   │     ├─ buildNoteHashReadRequestHints: 335ms (Node RPC)
   │     ├─ buildNullifierReadRequestHints: 661ms (Node RPC, BOTTLENECK)
   │     └─ getMasterSecretKeysAndAppKeyGenerators: 6ms
   │     💡 Can parallelize: 1,003ms → 661ms (save 342ms)
   └─ Kernel circuits: 1,310ms (15.6%)
      ├─ generateInitOutput: 112ms
      ├─ generateInnerOutput (3×): 391ms (152+112+127)
      ├─ generateResetOutput: 448ms
      └─ generateTailOutput: 104ms
```

### Key Findings from Call Hierarchy

**1. Every `privateCallPrivateFunction` calls `verifyCurrentClassId`:**

- Each nested call verifies the contract class ID
- Each verification makes 3 sequential `getPublicStorageAt` calls (~330ms each = ~990ms total)
- Total verifications: 4 (setup + 3 nested) = ~4,000ms spent on verification

**2. Oracle callbacks are made DURING WASM execution:**

- WASM execution is paused when oracle is called
- Oracle completes, then WASM resumes
- This means "Pure WASM" time is actually very small (~20% of each function)

**3. Call nesting structure:**

```
ObsidionAccount:entrypoint (top-level)
└─ privateCallPrivateFunction (oracle) → DevModule:validate_stateless
   └─ executePrivateFunction
└─ privateCallPrivateFunction (oracle) → ObsidionDeployerFPC:fee_entrypoint_private
   └─ executePrivateFunction
└─ privateCallPrivateFunction (oracle) → Token:transfer_private_to_private
   └─ executePrivateFunction
```

**4. Sequential bottleneck in Token transfer:**

- 11 sequential `storePendingTaggedLogs` calls
- Each: getTxEffect (~330ms) + appendToCapsuleArray (~5ms)
- Total: 3,761ms (14.8% of entire transaction!)

```

---

## 🔍 Critical Findings

### Finding #1: utilityFetchTaggedLogs - getTxEffect Calls Are The REAL Bottleneck! 🚨

**BREAKTHROUGH DISCOVERY:** Added detailed breakdown logging to `syncTaggedLogs` and `syncNoteNullifiers`

**The REAL Bottleneck:** Sequential `await` calls to `storePendingTaggedLogs` in a loop!

```

Token:transfer_private_to_private Breakdown (7,333ms total)
├─ utilityFetchTaggedLogs: 5,340ms (72.8%) ← THE BOTTLENECK
│ ├─ syncTaggedLogs: 5,006ms (93.7% of utilityFetchTaggedLogs)
│ │ ├─ Setup: 257ms (get recipients, contract name)
│ │ ├─ Get secrets: 18ms (fetch tagging secrets)
│ │ ├─ Compute tags: 10ms (compute siloed tags)
│ │ ├─ Fetch logs (Node RPC): 1,027ms (getLogsByTags)
│ │ ├─ Store logs (DB): 3,690ms ⚠️ THE REAL BOTTLENECK!
│ │ │ └─ 11 sequential calls to storePendingTaggedLogs:
│ │ │ // Code at line 526:
│ │ │ for (let logIndex = 0; logIndex < logsByTags.length; logIndex++) {
│ │ │ await this.#storePendingTaggedLogs(...); // ← SEQUENTIAL!
│ │ │ }
│ │ │ ├─ Call #1: 338ms (1 log: getTxEffect 331ms + DB 7ms)
│ │ │ ├─ Call #2: 337ms (1 log: getTxEffect 334ms + DB 3ms)
│ │ │ ├─ Call #3: 332ms (1 log: getTxEffect 330ms + DB 2ms)
│ │ │ ├─ Call #4: 340ms (1 log: getTxEffect 337ms + DB 3ms)
│ │ │ ├─ Call #5: 340ms (1 log: getTxEffect 336ms + DB 4ms)
│ │ │ ├─ Call #6: 329ms (1 log: getTxEffect 327ms + DB 2ms)
│ │ │ ├─ Call #7: 340ms (1 log: getTxEffect 338ms + DB 2ms)
│ │ │ ├─ Call #8: 334ms (1 log: getTxEffect 331ms + DB 3ms)
│ │ │ ├─ Call #9: 329ms (1 log: getTxEffect 326ms + DB 3ms)
│ │ │ ├─ Call #10: 336ms (1 log: getTxEffect 332ms + DB 4ms)
│ │ │ └─ Call #11: 330ms (1 log: getTxEffect 328ms + DB 2ms)
│ │ │ = 11 sequential calls × ~335ms = 3,685ms! 🔥
│ │ └─ Store indexes (DB): 1ms
│ └─ syncNoteNullifiers: 334ms (6.3%)
│ ├─ Setup (get notes): 3ms
│ ├─ Batch preparation: 0ms
│ ├─ findLeavesIndexes (Node RPC): 330ms (1 batch)
│ └─ Apply nullifiers (DB): 1ms
├─ utilityValidateEnqueuedNotesAndEvents: 402ms
└─ Pure WASM + other: ~1,600ms

```

**Root cause:** Sequential `await` loop calling `storePendingTaggedLogs` 11 times (pxe_oracle_interface.ts:526).
**See `OPTIMIZATIONS.md` for detailed implementation guide.**

**Per-call breakdown of utilityFetchTaggedLogs:**

- Call 1 (validate_stateless): 730ms
- Call 2 (fee_entrypoint_private): 1,717ms
- Call 3 (Token transfer): 5,340ms ⚠️ **MASSIVE!**
- **Total: 7,787ms (29.9% of entire transaction!)**

**Oracle Time Tracking:**

The upstream WASM simulator doesn't track oracle time separately, BUT we added performance logging directly to PXE oracle callback methods

- All key validation (utilityGetKeyValidationRequest, utilityGetSharedSecret)
- All DB lookups (utilityGetPublicKeysAndPartialAddress, etc.)

**Key Insights:**

1. **Sequential `await` in loop is the bottleneck:** 11 calls to `storePendingTaggedLogs` × 335ms = 3,685ms (50% of Token execution!)
2. **Oracle callbacks dominate Token transfer:** 5,742ms oracle / 7,333ms total = **78.3%**
3. **Pure WASM is only 22%** of Token transfer time (not 80% as initially assumed!)
4. **`getPublicStorageAt` is NOT called during oracle callbacks** - it's called in `verifyCurrentClassId` BEFORE each nested `executePrivateFunction` (see Finding #2)
5. **Parallelizing the 11 `storePendingTaggedLogs` calls could save 3.35 seconds** (12.9% of total transaction time)

---

### Finding #2: Nested Call Structure & getPublicStorageAt Clarification 🔍

**IMPORTANT:** `getPublicStorageAt` is NOT called during oracle callbacks as initially thought!

**The Nested Call Chain:**

```

executePrivateFunction (top-level)
├─ executePrivateFunction calls WASM
├─ WASM calls oracle callback: privateCallPrivateFunction (for nested calls)
│ ├─ verifyCurrentClassId ⚠️ <- getPublicStorageAt (3×) called HERE!
│ │ ├─ getPublicStorageAt: 326ms (Node RPC)
│ │ ├─ getPublicStorageAt: 332ms (Node RPC)
│ │ └─ getPublicStorageAt: 327ms (Node RPC)
│ ├─ getFunctionArtifact: ~120ms (DB)
│ ├─ deriveCallContext: ~1ms
│ └─ executePrivateFunction (nested) <- Recursive!
│ ├─ executePrivateFunction calls WASM again
│ └─ WASM calls oracle callbacks like utilityFetchTaggedLogs

```

**What this means:**

1. **`privateCallPrivateFunction` is an oracle callback** from WASM to perform nested private calls
2. **`verifyCurrentClassId` runs BEFORE each nested execution** and makes 3 sequential `getPublicStorageAt` calls (~980ms total)
3. **This happens for EACH nested call** (DevModule, ObsidionDeployerFPC, Token)
4. **Total `verifyCurrentClassId` time:** ~2.9 seconds (3 calls × ~980ms)

**File:** `contract_function_simulator/oracle/private_execution.ts` line 29

---

### Finding #3: getPublicStorageAt - THE BIGGEST Bottleneck! 🚨🔥

**CRITICAL DISCOVERY:** `getPublicStorageAt` is called **24 times** across the transaction!

**Total Impact:** 7,920ms (31.1% of entire transaction!)

**Where it's called:**

1. **In `verifyCurrentClassId`** (4 calls × 3 slots = 12 calls):
   - Setup verification: 3 calls (~990ms)
   - DevModule verification: 3 calls (~990ms)
   - ObsidionDeployerFPC verification: 3 calls (~990ms)
   - Token verification: 3 calls (~990ms)
   - **Subtotal: 12 calls = ~3,960ms**

2. **In `getUpdatedClassIdHints`** (4 calls × 3 slots = 12 calls):
   - Call 1: 3 calls (990ms)
   - Call 2: 3 calls (987ms)
   - Call 3: 3 calls (986ms)
   - Call 4: 3 calls (981ms)
   - **Subtotal: 12 calls = ~3,944ms**

**GRAND TOTAL: 24 calls × ~330ms = 7,904ms (31.1%)**

**Optimization Potential:**

- **Current (sequential):** 7,904ms
- **After prefetch (parallel):** max(330ms) = **330ms**
- **Savings: 7,574ms (29.8% of total transaction!)** 🚀🚀🚀

This would be the **#1 highest impact optimization** - even bigger than batching `storePendingTaggedLogs`!

**Implementation:** Pre-fetch all 24 storage reads at the start of `ContractFunctionSimulator.run()` by:
1. Extracting all contract addresses from `TxExecutionRequest`
2. Computing storage slots for each contract (4 contracts × 3 slots = 12 slots)
3. Launching all 24 `getPublicStorageAt` calls in parallel with `Promise.all()`
4. Caching results in `PXEOracleInterface` for the transaction

**See `VERIFY_CURRENT_CLASSID.md` for full implementation plan.**

---

### Finding #4: getUpdatedClassIdHints - Detailed Breakdown ✅ FULLY ANALYZED

**Time:** 5,270ms (20.7% of entire transaction!)

**Details:**

- Called 4 times (once per contract call)
- Each call: ~1,318ms average
- Sequential execution: each waits for previous
- Extremely consistent timing across calls

**Detailed Per-call Breakdown (from actual logs):**

| Call # | Total | readFromTree (3× getPublicStorageAt) | getPublicDataWitness | Other |
|--------|-------|--------------------------------------|----------------------|-------|
| 1 | 1,321ms | 990ms (74.9%) | 330ms (25.0%) | 1ms |
| 2 | 1,318ms | 987ms (74.9%) | 331ms (25.1%) | 0ms |
| 3 | 1,315ms | 986ms (75.0%) | 328ms (24.9%) | 1ms |
| 4 | 1,316ms | 981ms (74.5%) | 334ms (25.4%) | 1ms |
| **Total** | **5,270ms** | **3,944ms (74.8%)** | **1,323ms (25.1%)** | **3ms (0.1%)** |

**Key Findings:**

1. **`readFromTree` dominates:** 3,944ms = 12 `getPublicStorageAt` calls (4 contracts × 3 slots each)
   - Each `getPublicStorageAt` call: ~328ms average
   - This is the same bottleneck as in `verifyCurrentClassId`!

2. **`getPublicDataWitness` is moderate:** 1,323ms = 4 Node RPC calls
   - Each call: ~331ms average
   - Also a candidate for optimization (but lower priority)

3. **Everything else is negligible:** <1ms per call
   - `getContractUpdateSlots`: ~0ms (pure computation)
   - `computePublicDataTreeLeafSlot`: ~0ms (pure computation)
   - `construct result`: ~0ms (object construction)

**Optimization Status:**

- ✅ Mobile: Parallel prefetch implemented (saves ~4,000ms)
- ❌ Upstream: Sequential (5,270ms total)

---

### Finding #5: getContractArtifact Called 31 Times - Major Bottleneck! 🚨

**CRITICAL DISCOVERY:** `getContractArtifact()` is called **31 times** across the entire transaction, with **NO caching**!

**Breakdown by Phase:**

**During Execution (Simulation) - 19 calls:**
- ObsidionAccount: 80ms, 89ms, 52ms, 87ms = **4 calls, 308ms**
- DevModule: 79ms, 63ms, 41ms, 63ms = **4 calls, 246ms**
- ObsidionDeployerFPC: 99ms, 63ms, 63ms, 44ms = **4 calls, 269ms**
- **Token: 264ms, 223ms, 224ms, 228ms, 266ms, 347ms, 292ms = 7 calls, 1,844ms** ⚠️ (47% of execution artifact reads!)
- **Subtotal: 19 calls = 2,667ms (10.6% of total transaction)**

**During Witness Generation - 12 calls:**
- ObsidionAccount: 72ms, 85ms, 79ms = **3 calls, 236ms**
- DevModule: 49ms, 60ms, 44ms = **3 calls, 153ms**
- ObsidionDeployerFPC: 55ms, 71ms, 46ms = **3 calls, 172ms**
- **Token: 200ms, 266ms, 236ms = 3 calls, 702ms** ⚠️ (56% of witness gen artifact reads!)
- **Subtotal: 12 calls = 1,263ms (5.0% of total transaction)**

**GRAND TOTAL: 31 calls = 3,930ms (15.7% of total transaction!) 🔥**

**Root Cause Analysis:**

1. **No in-memory caching** - Every call reads from IndexedDB
2. **Token contract is 3-4× slower** - IndexedDB deserialization scales with artifact size
   - Small contracts: ~50-80ms per read
   - Token contract: ~220-265ms per read
3. **Multiple callers:**
   - `getFunctionArtifact()` during simulation (multiple times per contract)
   - `#getPrivateFunctionTreeForClassId()` during witness gen (2× per contract)
   - `getContractClass()` during witness gen (1× per contract)

**Optimization Potential:**

**With in-memory caching (Phase 4):**
- First access per contract: ~522ms (4 contracts, worst-case during execution)
- Subsequent 27 accesses: **0ms** (cache hits)
- **Savings: 3,930ms - 522ms = 3,408ms (13.6% of total transaction!) 🚀**

This is **9× more impactful** than initially estimated (was 366ms, now 3,408ms)!

**Why Token is slower:**
- Contains more functions, more bytecode
- IndexedDB deserialization: O(artifact size)
- 3-4× larger artifact = 3-4× slower reads

**Implementation Priority:** ⚡ **HIGH** (was Low, now High due to 13.6% savings!)

See `OPTIMIZATIONS.md` Phase 4 for implementation details.

---

### Finding #6: getPublicStorageAt ONLY in Setup (NOT in Oracle Callbacks)

**Important Discovery:** `getPublicStorageAt` is NOT called during oracle callbacks!

**Where it's actually called:**

- **Setup phase only:** `verifyCurrentClassId` (988ms, 3 sequential calls)
  - Call 1: 326ms
  - Call 2: 332ms
  - Call 3: 327ms

**Previous assumption was WRONG:** We thought `getPublicStorageAt` was being called during execution (oracle callbacks), but the new logging proves it's only in setup.

**During execution, the oracle callbacks are:**

- ✅ `utilityFetchTaggedLogs` (7,970ms total)
- ✅ `utilityValidateEnqueuedNotesAndEvents` (750ms total)
- ✅ Capsule operations (utilityLoadCapsule, utilityStoreCapsule)
- ✅ Key operations (utilityGetSharedSecret, utilityGetKeyValidationRequest)
- ❌ NOT getPublicStorageAt

**Implication:** The 985ms in `verifyCurrentClassId` can still be optimized (see Finding #5), but it's not part of the execution phase bottleneck.

---

### Finding #7: verifyCurrentClassId (988ms) - Can Be Parallelized

**Current state:** 3 sequential getPublicStorageAt calls

```

verifyCurrentClassId: 981ms
├─ getPublicStorageAt (slot 1): 322ms (Node RPC)
├─ getPublicStorageAt (slot 2): 326ms (Node RPC)
└─ getPublicStorageAt (slot 3): ~325ms (Node RPC, estimated)
Total: 973ms sequential

```

**File:** `contract_function_simulator/oracle/private_execution.ts` in `readCurrentClassId()`

---

### Finding #8: resetBuilder.build (1,009ms) - ✅ ANALYZED & PARALLELIZABLE

**Current state:** Single operation taking 977ms (12.1% of witness generation)

**Breakdown from new logs:**

```

[Perf][ResetBuilder] findPrivateKernelResetDimensions: 0ms
[Perf][ResetBuilder] getVkMembershipWitness: 0ms
[Perf][ResetBuilder] reduceReadRequestActions: 0ms
[Perf][ResetBuilder] All hints generation: 977ms ← 100% of time!

```

**Key Finding:** ALL 977ms is spent in hints generation (3 async operations executed sequentially)

**Detailed breakdown of hint generation (977ms):**

```

resetBuilder.build: 977ms
└─ All hints generation: 977ms (100%)
├─ buildNoteHashReadRequestHints: 326ms (33.4%) ⚠️ Node RPC - note hash tree queries
├─ buildNullifierReadRequestHints: 660ms (67.6%) ⚠️ Node RPC - nullifier tree queries (BOTTLENECK!)
└─ getMasterSecretKeysAndAppKeyGenerators: 5ms (0.5%) ✓ Fast

```

**Analysis:**

- **buildNullifierReadRequestHints is the bottleneck** (660ms = 68% of resetBuilder time)
  - Likely calls `getNullifierMembershipWitness` (Node RPC)
  - Queries nullifier tree for membership proofs
- **buildNoteHashReadRequestHints is moderate** (326ms)
  - Queries note hash tree for hints
- **getMasterSecretKeysAndAppKeyGenerators is negligible** (5ms)
  - Local key derivation, no network calls

**Note:** These 3 operations are independent and could be parallelized (see OPTIMIZATIONS.md for details).

---

### Finding #9: Variable DB Operation Times - Now Fully Explained! ✅

**Observation:** Some DB operations show high variance in timing (see Finding #5 for detailed analysis).

**getFunctionMembershipWitness:**

- Calls 1-3: 37-52ms (smaller contracts)
- Call 4: 208ms (Token contract - 5.6× slower!)

**getContractClassIdPreimage:**

- Calls 1-3: 36-75ms (smaller contracts)
- Call 4: 217ms (Token contract - 5.7× slower!)

**Why This Matters (Now Confirmed):**

The 4th `createPrivateCallData` call is for the **Token contract**, which has a significantly larger artifact than other contracts. This is confirmed by:

1. **Consistent 5-6× slowdown** across both methods
2. **Tree creation time also scales** - Token takes 41ms vs 10-12ms for others
3. **IndexedDB deserialization** scales with artifact size
4. **All computation operations** scale proportionally (tree building, hashing)

**Conclusion:** This is **expected behavior**, not a bug. Larger contracts take longer to load from IndexedDB.

---

---

## 📋 Full Transaction Log Examples

---

## 📊 Performance Logging Guide

The PXE has comprehensive performance logging. All logs are prefixed with `[Perf]`.

### Log Categories

**1. High-Level Transaction Phases**

```

[Perf][ProveTx] 1️⃣ sync ms=327
[Perf][ProveTx] 2️⃣ #executePrivate ms=14490
[Perf][ProveTx] 3️⃣ #prove (total) ms=8034
[Perf][ProveTx] ✅ TOTAL proveTx ms=22851

```

**2. Private Execution**

```

[Perf][Simulator] Setup time: 1106ms
[Perf][Simulator] verifyCurrentClassId: 969ms
[Perf][Simulator] getFunctionArtifact: 135ms
[Perf][Simulator] executePrivateFunction: 13384ms
[Perf][Simulator] Teardown time: 0.125ms

```

**3. Oracle Calls**

```

[Perf][Oracle][Node] getPublicStorageAt: 319ms ← Node RPC
[Perf][Oracle][DB] getContractInstance: 1ms ← Database
[Perf][Oracle][DB] getNotes: 2ms

```

**4. Storage Provider**

```

[Perf][Storage][ContractDataProvider] getContractInstance (DB read): 1ms
[Perf][Storage][ContractDataProvider] getContractArtifact (DB read): 9ms

```

**5. Witness Generation (Kernel)**

```

[Perf][Kernel] ======== proveWithKernels START ========
[Perf][Kernel] createPrivateCallData: 1402ms
[Perf][Kernel][createPrivateCallData] getUpdatedClassIdHints (Node RPC): 1299ms
[Perf][Kernel] generateInitOutput: 121ms
[Perf][Kernel] resetBuilder.build: 980ms
[Perf][Kernel] generateResetOutput: 303ms

```

**6. resetBuilder Breakdown (Detailed)**

```

[Perf][ResetBuilder] findPrivateKernelResetDimensions: 0ms
[Perf][ResetBuilder] getVkMembershipWitness: 0ms
[Perf][ResetBuilder] reduceReadRequestActions: 0ms
[Perf][ResetBuilder] Starting hint generation...
[Perf][ResetBuilder] ├─ buildNoteHashReadRequestHints: starting...
[Perf][ResetBuilder] ├─ buildNoteHashReadRequestHints: 326ms
[Perf][ResetBuilder] ├─ buildNullifierReadRequestHints: starting...
[Perf][ResetBuilder] ├─ buildNullifierReadRequestHints: 660ms ← BOTTLENECK
[Perf][ResetBuilder] └─ getMasterSecretKeysAndAppKeyGenerators: starting...
[Perf][ResetBuilder] └─ getMasterSecretKeysAndAppKeyGenerators: 5ms
[Perf][ResetBuilder] All hints generation (sequential): 992ms

```

**7. executePrivateFunction Breakdown (NEW)**

```

[Perf][ExecutePrivate][<functionName>] TOTAL: Xms
[Perf][ExecutePrivate][<functionName>] ├─ Pure WASM: Xms (X%)
[Perf][ExecutePrivate][<functionName>] └─ Oracle callbacks: Xms (X%)
[Perf][ExecutePrivate][<functionName>] extractPrivateCircuitPublicInputs: Xms
[Perf][ExecutePrivate][<functionName>] witnessMapToFields: Xms
[Perf][ExecutePrivate][<functionName>] getContractClassLogs: Xms
[Perf][ExecutePrivate][<functionName>] privateLoadFromExecutionCache: Xms
[Perf][ExecutePrivate][<functionName>] gather oracle results: Xms
[Perf][ExecutePrivate][<functionName>] time subtraction calc: Xms
[Perf][ExecutePrivate][<functionName>] TOTAL post-processing: Xms

````

**Note:** Oracle callback time shows as 0ms because WASM simulator doesn't track oracle time separately

### How to Analyze Logs

**Step 1: Collect logs**

```javascript
// In browser console
const perfLogs = logs.filter(l => l.includes('[Perf]'));
console.log(perfLogs.join('\n'));
````

**Step 2: Identify bottlenecks**

- Look for operations > 100ms
- Check for `(Node RPC)` markers → network calls
- Count repeated operations

**Step 3: Calculate percentages**

```javascript
// Example: Find what % of time is getUpdatedClassIdHints
const total = 22851;
const hints = 5205;
const percentage = ((hints / total) * 100).toFixed(1); // 22.8%
```

**Step 4: Validate optimizations**

- Before: `createPrivateCallData: 1402ms` (getUpdatedClassIdHints: 1299ms)
- After: `createPrivateCallData: ~100ms` (using cached hints)
- Savings = 1402 - 100 = 1302ms per call × 4 calls = 5,208ms ✓

---

## 🎓 Analysis Methodology

### How This Analysis Was Created

1. **Collected real transaction logs** from token transfer in browser
2. **Parsed all `[Perf]` logs** to extract timings
3. **Grouped operations** by phase (Sync, Execute, Witness Gen)
4. **Calculated percentages** of total time for each operation
5. **Identified bottlenecks** (operations > 100ms or high %)
6. **Analyzed code** to understand what each operation does
7. **Calculated optimization potential** based on parallelization opportunities
8. **Validated with actual mobile implementation** to confirm savings

### Key Insights

1. **`getPublicStorageAt` is THE #1 bottleneck** - 24 sequential calls taking 7,904ms (31.1% of transaction!) 🚨

   - 12 calls in `verifyCurrentClassId` (4 contracts × 3 slots)
   - 12 calls in `getUpdatedClassIdHints` (4 contracts × 3 slots)
   - **Pre-fetching all 24 in parallel could save 7,574ms (29.8%)!** 🚀

2. **Sequential `await` in loops is bottleneck #2** - 11 sequential calls to `storePendingTaggedLogs` taking 3.7 seconds (14.5% of transaction)

3. **Oracle callbacks dominate execution** - 78% of Token transfer time is oracle callbacks, not pure WASM

4. **Measure at the right level** - Had to add detailed logging to find the real culprits:

   - `syncTaggedLogs` breakdown revealed `storePendingTaggedLogs` loop
   - `getUpdatedClassIdHints` breakdown revealed `readFromTree` dominance

5. **Nested call structure matters** - privateCallPrivateFunction is an oracle callback from WASM that triggers recursive executePrivateFunction

6. **Focus on network I/O** - 60%+ of time is Node RPC calls that can be batched/cached/parallelized

7. **Sequential operations are the enemy** - A simple for-loop with `await` blocks parallelization! Use `Promise.all` instead

8. **DB is fast** - Database operations only take ~60ms total for all log storage

---

---

---

**Last Updated:** 2025-11-30  
**Analysis Status:** ✅ Complete - All major bottlenecks identified and documented with detailed breakdowns  
**Key Finding:** `getPublicStorageAt` is THE #1 bottleneck (24 calls = 7.9s / 31.1% of total!)  
**For Implementation Details:** See `VERIFY_CURRENT_CLASSID.md` and `OPTIMIZATIONS.md`

**Top 4 Optimization Opportunities:**

1. 🥇 Parallelize + Cache `getPublicStorageAt` (24 calls): Save **6,000ms (23.6%)**
2. 🥈 Cache `getContractArtifact` (31 calls): Save **3,408ms (13.6%)**
3. 🥉 Batch `storePendingTaggedLogs` (11 calls): Save **3,350ms (13.2%)**
4. 🎯 Parallelize `resetBuilder.build` hints: Save **342ms (1.3%)**

**Combined potential savings: 13,100ms (51.5% faster!) → 25.4s → 12.3s** 🚀🚀🚀
