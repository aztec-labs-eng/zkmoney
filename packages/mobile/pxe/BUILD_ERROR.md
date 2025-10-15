```
jack-sw@Mbp2-4 pxe % pnpm  build

> @aztec/pxe@0.1.0 build /Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/pxe
> pnpm run clean && tsc -b


> @aztec/pxe@0.1.0 clean /Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/pxe
> rm -rf ./dest .tsbuildinfo ./src/config/package_info.ts

src/contract_function_simulator/oracle/oracle.ts:55:7 - error TS2322: Type '(([version]: string[]) => Promise<never[]>) | (() => Promise<string[]>) | ((_length: string[], values: string[], [hash]: string[]) => Promise<string[]>) | (([returnsHash]: string[]) => Promise<string[][]>) | ... 40 more ... | (([address]: string[]) => Promise<...>)' is not assignable to type '(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>'.
  Type '([version]: string[]) => Promise<never[]>' is not assignable to type '(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>'.
    Types of parameters '__0' and 'args' are incompatible.
      Type 'ForeignCallInput' is missing the following properties from type 'string[]': length, pop, push, concat, and 35 more.

55       acc[name] = method.bind(this);
         ~~~~~~~~~

src/entrypoints/client/bundle/utils.ts:54:72 - error TS2345: Argument of type 'NativeACVMSimulator' is not assignable to parameter of type 'CircuitSimulator'.
  Types of property 'executeUserCircuit' are incompatible.
    Type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm_types", { with: { "resolution-mode": "import" } }).WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/std...' is not assignable to type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/stdlib/dest...'.
      Types of parameters 'callback' and 'callback' are incompatible.
        Type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+simulator@2.0.3_typescript@5.7.3_zod@3.25.76/node_modules/@aztec/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback' is not assignable to type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback'.
          'string' index signatures are incompatible.
            Type '(...args: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").ForeignCallInput[]) => Promise<...>' is not assignable to type '(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>'.
              Types of parameters 'args' and 'args' are incompatible.
                Type 'ForeignCallInput' is missing the following properties from type 'string[]': length, pop, push, concat, and 35 more.

54   const prover = options.prover ?? new BBWASMBundlePrivateKernelProver(simulator, 16, proverLogger)
                                                                          ~~~~~~~~~

src/entrypoints/client/lazy/utils.ts:53:70 - error TS2345: Argument of type 'NativeACVMSimulator' is not assignable to parameter of type 'CircuitSimulator'.
  Types of property 'executeUserCircuit' are incompatible.
    Type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm_types", { with: { "resolution-mode": "import" } }).WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/std...' is not assignable to type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/stdlib/dest...'.
      Types of parameters 'callback' and 'callback' are incompatible.
        Type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+simulator@2.0.3_typescript@5.7.3_zod@3.25.76/node_modules/@aztec/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback' is not assignable to type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback'.
          'string' index signatures are incompatible.
            Type '(...args: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").ForeignCallInput[]) => Promise<...>' is not assignable to type '(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>'.
              Types of parameters 'args' and 'args' are incompatible.
                Type 'ForeignCallInput' is missing the following properties from type 'string[]': length, pop, push, concat, and 35 more.

53   const prover = options.prover ?? new BBWASMLazyPrivateKernelProver(simulator, 16, proverLogger)
                                                                        ~~~~~~~~~

src/entrypoints/server/utils.ts:124:48 - error TS2345: Argument of type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/circuit_simulator", { with: { "resolution-mode": "import" } }).CircuitSimulator' is not assignable to parameter of type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+simulator@2.0.3_typescript@5.7.3_zod@3.25.76/node_modules/@aztec/simulator/dest/private/circuit_simulator", { with: { "resolution-mode": "import" } }).CircuitSimulator'.
  Types of property 'executeUserCircuit' are incompatible.
    Type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm_types", { with: { "resolution-mode": "import" } }).WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/std...' is not assignable to type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/stdlib/dest...'.
      Types of parameters 'callback' and 'callback' are incompatible.
        Type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+simulator@2.0.3_typescript@5.7.3_zod@3.25.76/node_modules/@aztec/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback' is not assignable to type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback'.
          'string' index signatures are incompatible.
            Type '(...args: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").ForeignCallInput[]) => Promise<...>' is not assignable to type '(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>'.
              Types of parameters 'args' and 'args' are incompatible.
                Type 'ForeignCallInput' is missing the following properties from type 'string[]': length, pop, push, concat, and 35 more.

124     return new BBWASMBundlePrivateKernelProver(simulator, 16, logger)
                                                   ~~~~~~~~~

src/entrypoints/server/utils.ts:132:7 - error TS2345: Argument of type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/circuit_simulator", { with: { "resolution-mode": "import" } }).CircuitSimulator' is not assignable to parameter of type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+simulator@2.0.3_typescript@5.7.3_zod@3.25.76/node_modules/@aztec/simulator/dest/private/circuit_simulator", { with: { "resolution-mode": "import" } }).CircuitSimulator'.
  Types of property 'executeUserCircuit' are incompatible.
    Type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm_types", { with: { "resolution-mode": "import" } }).WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/std...' is not assignable to type '(input: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").WitnessMap, artifact: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+stdlib@2.0.3_typescript@5.7.3/node_modules/@aztec/stdlib/dest...'.
      Types of parameters 'callback' and 'callback' are incompatible.
        Type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+simulator@2.0.3_typescript@5.7.3_zod@3.25.76/node_modules/@aztec/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback' is not assignable to type 'import("/Users/jack-sw/codes/obsidion/obsidion-wallet/packages/mobile/simulator/dest/private/acvm/acvm", { with: { "resolution-mode": "import" } }).ACIRCallback'.
          'string' index signatures are incompatible.
            Type '(...args: import("/Users/jack-sw/codes/obsidion/obsidion-wallet/node_modules/.pnpm/@aztec+noir-acvm_js@2.0.3/node_modules/@aztec/noir-acvm_js/web/acvm_js").ForeignCallInput[]) => Promise<...>' is not assignable to type '(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>'.
              Types of parameters 'args' and 'args' are incompatible.
                Type 'ForeignCallInput' is missing the following properties from type 'string[]': length, pop, push, concat, and 35 more.

132       simulator,
          ~~~~~~~~~


Found 5 errors.

 ELIFECYCLE  Command failed with exit code 1.
jack-sw@Mbp2-4 pxe %
```

solution:

This is happening because of **package version conflicts**:

## Root Cause

1. **`@aztec/bb-prover`** depends on npm version `@aztec/simulator@2.0.3` (not your local mobile
   one)
2. That npm simulator uses `@aztec/noir-acvm_js@2.0.3` (WASM version) where
   `ForeignCallInput = string[]`
3. Your **mobile simulator** uses the custom `acvm_rn_js` where internally
   `ForeignCallInput = { name: string; args: any[] }`
4. TypeScript sees these as **two different types** from two different packages

## The Conflict Chain

```
BBWASMBundlePrivateKernelProver (from @aztec/bb-prover)
  ↓ expects
CircuitSimulator (from @aztec/simulator@2.0.3 npm)
  ↓ which uses
ACIRCallback with ForeignCallInput = string[] (from @aztec/noir-acvm_js@2.0.3)

But you're passing:
NativeACVMSimulator (from your local mobile/simulator)
  ↓ which implements
CircuitSimulator (from local mobile/simulator)
  ↓ which uses
ACIRCallback with ForeignCallInput = { name: string; args: any[] } (internal type)
```

## Solution

You need `@aztec/bb-prover` to use `workspace:^` for `@aztec/simulator` dependency so it uses your
local mobile version instead of the npm version. However, you deleted the `bb-prover` folder, so you
either need to:

1. **Restore bb-prover** and fix its dependencies to use workspace versions
2. **Don't use bb-prover** - create mobile-specific prover implementations
3. **Type cast** as a workaround (not recommended): `simulator as any`
