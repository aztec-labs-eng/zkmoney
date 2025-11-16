import type { Fr } from '@aztec/foundation/fields';
import { toArray } from '@aztec/foundation/iterable';
import type { MembershipWitness } from '@aztec/foundation/trees';
import type { AztecAsyncKVStore, AztecAsyncMap } from '@aztec/kv-store';
import {
  type ContractArtifact,
  type FunctionAbi,
  type FunctionArtifact,
  type FunctionArtifactWithContractName,
  type FunctionDebugMetadata,
  FunctionSelector,
  FunctionType,
  contractArtifactFromBuffer,
  contractArtifactToBuffer,
  getFunctionDebugMetadata,
} from '@aztec/stdlib/abi';
import { AztecAddress } from '@aztec/stdlib/aztec-address';
import {
  type ContractClass,
  type ContractInstanceWithAddress,
  SerializableContractInstance,
  getContractClassFromArtifact,
} from '@aztec/stdlib/contract';

import type { DataProvider } from '../data_provider.js';
import { PrivateFunctionsTree } from './private_functions_tree.js';

/**
 * ContractDataProvider serves as a data manager and retriever for Aztec.nr contracts.
 * It provides methods to obtain contract addresses, function ABI, bytecode, and membership witnesses
 * from a given contract address and function selector. The class maintains a cache of ContractTree instances
 * to efficiently serve the requested data. It interacts with the ContractDatabase and AztecNode to fetch
 * the required information and facilitate cryptographic proof generation.
 */
export class ContractDataProvider implements DataProvider {
  /** Map from contract class id to private function tree. */
  // TODO: Update it to be LRU cache so that it doesn't keep all the data all the time.
  #privateFunctionTrees: Map<string, PrivateFunctionsTree> = new Map();

  /** In-memory cache for contract artifacts to avoid repeated DB reads */
  #artifactCache: Map<string, ContractArtifact> = new Map();

  /** In-memory cache for contract classes to avoid repeated computation */
  #contractClassCache: Map<string, ContractClass> = new Map();

  /** In-memory cache for contract instances to avoid repeated DB reads */
  #contractInstanceCache: Map<string, ContractInstanceWithAddress> = new Map();

  /** Map from contract address to contract class id */
  #contractClassIdMap: Map<string, Fr> = new Map();

  #contractArtifacts: AztecAsyncMap<string, Buffer>;
  #contractInstances: AztecAsyncMap<string, Buffer>;

  constructor(store: AztecAsyncKVStore) {
    this.#contractArtifacts = store.openMap('contract_artifacts');
    this.#contractInstances = store.openMap('contracts_instances');
  }

  // Setters

  public async addContractArtifact(id: Fr, contract: ContractArtifact): Promise<void> {
    const privateFunctions = contract.functions.filter(
      functionArtifact => functionArtifact.functionType === FunctionType.PRIVATE,
    );

    const privateSelectors = await Promise.all(
      privateFunctions.map(async privateFunctionArtifact =>
        (
          await FunctionSelector.fromNameAndParameters(privateFunctionArtifact.name, privateFunctionArtifact.parameters)
        ).toString(),
      ),
    );

    if (privateSelectors.length !== new Set(privateSelectors).size) {
      throw new Error('Repeated function selectors of private functions');
    }

    await this.#contractArtifacts.set(id.toString(), contractArtifactToBuffer(contract));
  }

  async addContractInstance(contract: ContractInstanceWithAddress): Promise<void> {
    const key = contract.address.toString();
    this.#contractClassIdMap.set(key, contract.currentContractClassId);

    // Invalidate cache when adding/updating a contract instance
    this.#contractInstanceCache.delete(key);

    await this.#contractInstances.set(key, new SerializableContractInstance(contract).toBuffer());
  }

  // Private getters

  async #getContractClassId(contractAddress: AztecAddress): Promise<Fr | undefined> {
    if (!this.#contractClassIdMap.has(contractAddress.toString())) {
      const instance = await this.getContractInstance(contractAddress);
      if (!instance) {
        return;
      }
      this.#contractClassIdMap.set(contractAddress.toString(), instance.currentContractClassId);
    }
    return this.#contractClassIdMap.get(contractAddress.toString());
  }

  /**
   * Retrieve or create a ContractTree instance based on the provided class id.
   * If an existing tree with the same class id is found in the cache, it will be returned.
   * Otherwise, a new ContractTree instance will be created using the contract data from the database
   * and added to the cache before returning.
   *
   * @param classId - The class id of the contract for which the ContractTree is required.
   * @returns A ContractTree instance associated with the specified contract address.
   * @throws An Error if the contract is not found in the ContractDatabase.
   */
  async #getPrivateFunctionTreeForClassId(classId: Fr): Promise<PrivateFunctionsTree | undefined> {
    const classIdStr = classId.toString();
    const cached = this.#privateFunctionTrees.has(classIdStr);
    // // eslint-disable-next-line no-console
    // console.log(
    //   `[Perf][ContractDataProvider] #getPrivateFunctionTreeForClassId cached=${cached} classId=${classIdStr.slice(0, 16)}...`,
    // )

    if (!cached) {
      const t0 = Date.now();
      const artifact = await this.getContractArtifact(classId);
      const t1 = Date.now();

      if (!artifact) {
        return;
      }

      // Calculate artifact size for performance analysis
      const artifactSizeBytes = JSON.stringify(artifact).length;
      const artifactSizeKB = (artifactSizeBytes / 1024).toFixed(2);
      const numFunctions = artifact.functions.length;

      // // eslint-disable-next-line no-console
      // console.log(
      //   `[Perf][ContractDataProvider] getContractArtifact ms=${t1 - t0} size=${artifactSizeKB}KB functions=${numFunctions} name=${artifact.name}`,
      // )

      const t2 = Date.now();
      const tree = await PrivateFunctionsTree.create(artifact);
      const t3 = Date.now();
      // // eslint-disable-next-line no-console
      // console.log(`[Perf][ContractDataProvider] PrivateFunctionsTree.create ms=${t3 - t2}`)

      this.#privateFunctionTrees.set(classIdStr, tree);
    }
    return this.#privateFunctionTrees.get(classIdStr)!;
  }

  async #getContractArtifactByAddress(contractAddress: AztecAddress): Promise<ContractArtifact | undefined> {
    const contractClassId = await this.#getContractClassId(contractAddress);
    return contractClassId && this.getContractArtifact(contractClassId);
  }

  // Public getters

  async getContractsAddresses(): Promise<AztecAddress[]> {
    const keys = await toArray(this.#contractInstances.keysAsync());
    return keys.map(AztecAddress.fromString);
  }

  /** Returns a contract instance for a given address. Throws if not found. */
  public async getContractInstance(contractAddress: AztecAddress): Promise<ContractInstanceWithAddress | undefined> {
    const key = contractAddress.toString();

    // Check in-memory cache first
    if (this.#contractInstanceCache.has(key)) {
      return this.#contractInstanceCache.get(key);
    }

    // Cache miss - read from DB
    const contract = await this.#contractInstances.getAsync(key);
    const instance =
      contract && SerializableContractInstance.fromBuffer(Buffer.from(contract)).withAddress(contractAddress);

    // Store in cache for future use
    if (instance) {
      this.#contractInstanceCache.set(key, instance);
      // eslint-disable-next-line no-console
      // console.log(`[Perf][ContractDataProvider] getContractInstance CACHED ${key.slice(0, 10)}...`)
    }

    return instance;
  }

  public async getContractArtifact(contractClassId: Fr): Promise<ContractArtifact | undefined> {
    const key = contractClassId.toString();

    // Check in-memory cache first
    if (this.#artifactCache.has(key)) {
      // eslint-disable-next-line no-console
      // console.log(
      //   `[Perf][ContractDataProvider] getContractArtifact CACHE HIT for ${key.slice(0, 16)}...`,
      // )
      return this.#artifactCache.get(key);
    }

    // Cache miss - read from DB
    const contract = await this.#contractArtifacts.getAsync(key);
    // TODO(@spalladino): AztecAsyncMap lies and returns Uint8Arrays instead of Buffers, hence the extra Buffer.from.
    const artifact = contract && contractArtifactFromBuffer(Buffer.from(contract));

    // Store in cache for future use
    if (artifact) {
      this.#artifactCache.set(key, artifact);
      // eslint-disable-next-line no-console
      console.log(`[Perf][ContractDataProvider] getContractArtifact CACHED ${key.slice(0, 16)}... (${artifact.name})`);
    }

    return artifact;
  }

  /** Returns a contract class for a given class id. Throws if not found. */
  public async getContractClass(contractClassId: Fr): Promise<ContractClass | undefined> {
    const key = contractClassId.toString();

    // Check cache first
    if (this.#contractClassCache.has(key)) {
      // eslint-disable-next-line no-console
      // console.log(
      //   `[Perf][ContractDataProvider] getContractClass CACHE HIT for ${key.slice(0, 16)}...`,
      // )
      return this.#contractClassCache.get(key);
    }

    // Cache miss - compute contract class
    const t0 = Date.now();
    const artifact = await this.getContractArtifact(contractClassId);
    if (!artifact) {
      return undefined;
    }

    const contractClass = await getContractClassFromArtifact(artifact);
    const t1 = Date.now();

    // Store in cache
    this.#contractClassCache.set(key, contractClass);

    // Calculate size for performance analysis
    const classSizeBytes = JSON.stringify(contractClass).length;
    const classSizeKB = (classSizeBytes / 1024).toFixed(2);

    // eslint-disable-next-line no-console
    console.log(
      `[Perf][ContractDataProvider] getContractClass CACHED ${key.slice(0, 16)}... ms=${t1 - t0} size=${classSizeKB}KB`,
    );

    return contractClass;
  }

  public async getContract(
    address: AztecAddress,
  ): Promise<(ContractInstanceWithAddress & ContractArtifact) | undefined> {
    const instance = await this.getContractInstance(address);
    if (!instance) {
      return;
    }
    const artifact = await this.getContractArtifact(instance.currentContractClassId);
    if (!artifact) {
      return;
    }
    return { ...instance, ...artifact };
  }

  /**
   * Retrieves the artifact of a specified function within a given contract.
   * The function is identified by its selector, which is a unique code generated from the function's signature.
   * Throws an error if the contract address or function selector are invalid or not found.
   *
   * @param contractAddress - The AztecAddress representing the contract containing the function.
   * @param selector - The function selector.
   * @returns The corresponding function's artifact as an object.
   */
  public async getFunctionArtifact(
    contractAddress: AztecAddress,
    selector: FunctionSelector,
  ): Promise<FunctionArtifactWithContractName | undefined> {
    const t_total_start = performance.now();

    const t_artifact_start = performance.now();
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    const t_artifact_end = performance.now();
    console.log(
      `[Perf][ContractDataProvider.getFunctionArtifact] getContractArtifactByAddress: ${(t_artifact_end - t_artifact_start).toFixed(1)}ms`,
    );

    const t_find_start = performance.now();
    const fnArtifact = artifact && (await this.#findFunctionArtifactBySelector(artifact, selector));
    const t_find_end = performance.now();
    console.log(
      `[Perf][ContractDataProvider.getFunctionArtifact] findFunctionArtifactBySelector: ${(t_find_end - t_find_start).toFixed(1)}ms`,
    );

    const t_total_end = performance.now();
    console.log(
      `[Perf][ContractDataProvider.getFunctionArtifact] TOTAL: ${(t_total_end - t_total_start).toFixed(1)}ms`,
    );

    return fnArtifact && { ...fnArtifact, contractName: artifact.name };
  }

  public async getPublicFunctionArtifact(
    contractAddress: AztecAddress,
  ): Promise<FunctionArtifactWithContractName | undefined> {
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    const fnArtifact = artifact && artifact.functions.find(fn => fn.functionType === FunctionType.PUBLIC);
    return fnArtifact && { ...fnArtifact, contractName: artifact.name };
  }

  /**
   * Retrieves the artifact of a specified function within a given contract.
   * The function is identified by its name, which is unique within a contract.
   * Throws if the contract has not been added to the database.
   *
   * @param contractAddress - The AztecAddress representing the contract containing the function.
   * @param functionName - The name of the function.
   * @returns The corresponding function's artifact as an object
   */
  public async getFunctionArtifactByName(
    contractAddress: AztecAddress,
    functionName: string,
  ): Promise<FunctionArtifact | undefined> {
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    return artifact?.functions.find(fn => fn.name === functionName);
  }

  public async getFunctionAbi(
    contractAddress: AztecAddress,
    selector: FunctionSelector,
  ): Promise<FunctionAbi | undefined> {
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    return artifact && (await this.#findFunctionAbiBySelector(artifact, selector));
  }

  // /**
  //  * Retrieves the debug metadata of a specified function within a given contract.
  //  * The function is identified by its selector, which is a unique code generated from the function's signature.
  //  * Returns undefined if the debug metadata for the given function is not found.
  //  * Throws if the contract has not been added to the database.
  //  *
  //  * @param contractAddress - The AztecAddress representing the contract containing the function.
  //  * @param selector - The function selector.
  //  * @returns The corresponding function's artifact as an object.
  //  */
  // public async getFunctionDebugMetadata(
  //   contractAddress: AztecAddress,
  //   selector: FunctionSelector,
  // ): Promise<FunctionDebugMetadata | undefined> {
  //   const t_total_start = performance.now()

  //   const t_artifact_start = performance.now()
  //   const artifact = await this.#getContractArtifactByAddress(contractAddress)
  //   const t_artifact_end = performance.now()
  //   console.log(
  //     `[Perf][ContractDataProvider.getFunctionDebugMetadata] getContractArtifactByAddress: ${(t_artifact_end - t_artifact_start).toFixed(1)}ms`,
  //   )

  //   const t_find_start = performance.now()
  //   const fnArtifact = artifact && (await this.#findFunctionArtifactBySelector(artifact, selector))
  //   const t_find_end = performance.now()
  //   console.log(
  //     `[Perf][ContractDataProvider.getFunctionDebugMetadata] findFunctionArtifactBySelector: ${(t_find_end - t_find_start).toFixed(1)}ms`,
  //   )

  //   const t_getmeta_start = performance.now()
  //   const result = fnArtifact && getFunctionDebugMetadata(artifact, fnArtifact)
  //   const t_getmeta_end = performance.now()
  //   console.log(
  //     `[Perf][ContractDataProvider.getFunctionDebugMetadata] getFunctionDebugMetadata: ${(t_getmeta_end - t_getmeta_start).toFixed(1)}ms`,
  //   )

  //   const t_total_end = performance.now()
  //   console.log(
  //     `[Perf][ContractDataProvider.getFunctionDebugMetadata] TOTAL: ${(t_total_end - t_total_start).toFixed(1)}ms`,
  //   )

  //   return result
  // }

  #debugMetadataCache: Map<string, FunctionDebugMetadata> = new Map();

  public async getFunctionDebugMetadata(
    contractAddress: AztecAddress,
    selector: FunctionSelector,
  ): Promise<FunctionDebugMetadata | undefined> {
    const t_total_start = performance.now();
    // Check cache first
    const cacheKey = `${contractAddress.toString()}_${selector.toString()}`;
    if (this.#debugMetadataCache.has(cacheKey)) {
      const t_cache_end = performance.now();
      console.log(
        `[Perf][ContractDataProvider.getFunctionDebugMetadata] CACHE HIT: ${(t_cache_end - t_total_start).toFixed(1)}ms`,
      );
      return this.#debugMetadataCache.get(cacheKey);
    }

    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    const fnArtifact = artifact && (await this.#findFunctionArtifactBySelector(artifact, selector));
    const result = fnArtifact && getFunctionDebugMetadata(artifact, fnArtifact);

    // Cache the result
    if (result) {
      this.#debugMetadataCache.set(cacheKey, result);
    }

    const t_total_end = performance.now();
    console.log(
      `[Perf][ContractDataProvider.getFunctionDebugMetadata] TOTAL: ${(t_total_end - t_total_start).toFixed(1)}ms`,
    );

    return result;
  }

  public async getPublicFunctionDebugMetadata(
    contractAddress: AztecAddress,
  ): Promise<FunctionDebugMetadata | undefined> {
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    const fnArtifact = artifact && artifact.functions.find(fn => fn.functionType === FunctionType.PUBLIC);
    return fnArtifact && getFunctionDebugMetadata(artifact, fnArtifact);
  }

  /**
   * Retrieve the function membership witness for the given contract class and function selector.
   * The function membership witness represents a proof that the function belongs to the specified contract.
   * Throws an error if the contract address or function selector is unknown.
   *
   * @param contractClassId - The id of the class.
   * @param selector - The function selector.
   * @returns A promise that resolves with the MembershipWitness instance for the specified contract's function.
   */
  public async getFunctionMembershipWitness(
    contractClassId: Fr,
    selector: FunctionSelector,
  ): Promise<MembershipWitness<5> | undefined> {
    const t0 = Date.now();
    const tree = await this.#getPrivateFunctionTreeForClassId(contractClassId);
    const t1 = Date.now();
    // // eslint-disable-next-line no-console
    // console.log(`[Perf][ContractDataProvider] getPrivateFunctionTreeForClassId ms=${t1 - t0}`)
    const t2 = Date.now();
    const witness = await tree?.getFunctionMembershipWitness(selector);
    const t3 = Date.now();
    // // eslint-disable-next-line no-console
    // console.log(`[Perf][ContractDataProvider] tree.getFunctionMembershipWitness ms=${t3 - t2}`)
    return witness;
  }

  public async getDebugContractName(contractAddress: AztecAddress) {
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    return artifact?.name;
  }

  public async getDebugFunctionName(contractAddress: AztecAddress, selector: FunctionSelector) {
    const t_total_start = performance.now();

    const t_artifact_start = performance.now();
    const artifact = await this.#getContractArtifactByAddress(contractAddress);
    const t_artifact_end = performance.now();
    // console.log(
    //   `[Perf][ContractDataProvider.getDebugFunctionName] getContractArtifactByAddress: ${(t_artifact_end - t_artifact_start).toFixed(1)}ms`,
    // )

    const t_find_start = performance.now();
    const fnArtifact = artifact && (await this.#findFunctionAbiBySelector(artifact, selector));
    const t_find_end = performance.now();
    // console.log(
    //   `[Perf][ContractDataProvider.getDebugFunctionName] findFunctionAbiBySelector: ${(t_find_end - t_find_start).toFixed(1)}ms`,
    // )

    const t_total_end = performance.now();
    // console.log(
    //   `[Perf][ContractDataProvider.getDebugFunctionName] TOTAL: ${(t_total_end - t_total_start).toFixed(1)}ms`,
    // )

    return `${artifact?.name ?? contractAddress}:${fnArtifact?.name ?? selector}`;
  }

  public async getSize() {
    return (await toArray(this.#contractInstances.valuesAsync()))
      .concat(await toArray(this.#contractArtifacts.valuesAsync()))
      .reduce((sum, value) => sum + value.length, 0);
  }

  async #findFunctionArtifactBySelector(
    artifact: ContractArtifact,
    selector: FunctionSelector,
  ): Promise<FunctionArtifact | undefined> {
    const functions = artifact.functions;
    for (let i = 0; i < functions.length; i++) {
      const fn = functions[i];
      const fnSelector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters);
      if (fnSelector.equals(selector)) {
        return fn;
      }
    }
  }

  async #findFunctionAbiBySelector(
    artifact: ContractArtifact,
    selector: FunctionSelector,
  ): Promise<FunctionAbi | undefined> {
    const functions = [...artifact.functions, ...(artifact.nonDispatchPublicFunctions ?? [])];
    for (let i = 0; i < functions.length; i++) {
      const fn = functions[i];
      const fnSelector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters);
      if (fnSelector.equals(selector)) {
        return fn;
      }
    }
  }
}
