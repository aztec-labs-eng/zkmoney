#!/usr/bin/env node
/**
 * Transform Aztec codegen output to injectable artifact format
 * 
 * This script transforms the auto-generated TypeScript artifacts from aztec codegen
 * to a format where the artifact is injectable (passed as a parameter) instead of
 * being hardcoded via JSON import.
 * 
 * Usage: node transform-artifact.js <input-file> [output-file]
 * If output-file is not provided, the input file will be overwritten.
 */

const fs = require('fs');
const path = require('path');

function transformArtifact(content) {
  // Extract contract name from the class definition
  const classMatch = content.match(/export class (\w+)Contract extends ContractBase/);
  if (!classMatch) {
    throw new Error('Could not find contract class definition');
  }
  const contractName = classMatch[1];
  const fullContractName = `${contractName}Contract`;
  const artifactConst = `${contractName}ContractArtifact`;
  
  // 1. Remove JSON import line (matches various import patterns)
  content = content.replace(
    /import \w+ContractArtifactJson from ['"][^'"]+['"] with \{ type: ['"]json['"] \};\n?/g,
    ''
  );
  
  // 2. Remove artifact constant export
  content = content.replace(
    /export const \w+ContractArtifact = loadContractArtifact\(\w+ContractArtifactJson as NoirCompiledContract\);\n*/g,
    ''
  );
  
  // 3. Transform constructor - handle both single-line and multi-line formats
  // Match constructor with XXXContractArtifact in super() call
  content = content.replace(
    /private constructor\(\s*\n?\s*address: AztecAddress,\s*\n?\s*wallet: Wallet,?\s*\n?\s*\)\s*\{[\s\S]*?super\(address,\s*\w+ContractArtifact,\s*wallet\);?\s*\n?\s*\}/g,
    `private constructor(address: AztecAddress, artifact: ContractArtifact, wallet: Wallet) {\n    super(address, artifact, wallet)\n  }`
  );
  
  // 4. Transform at() method - handle both single-line and multi-line
  content = content.replace(
    new RegExp(
      `public static at\\([\\s\\S]*?address: AztecAddress,[\\s\\S]*?wallet: Wallet,?[\\s\\S]*?\\):[\\s\\S]*?${fullContractName}[\\s\\S]*?\\{[\\s\\S]*?return Contract\\.at\\(address,\\s*${fullContractName}\\.artifact,\\s*wallet\\)[\\s\\S]*?as ${fullContractName};?[\\s\\S]*?\\}`,
      'g'
    ),
    `public static at(address: AztecAddress, artifact: ContractArtifact, wallet: Wallet) {\n    return Contract.at(address, artifact, wallet) as ${fullContractName}\n  }`
  );
  
  // 5. Transform deploy() method
  // Match: public static deploy(wallet: Wallet, ...args) { return new DeployMethod<XXX>(...) }
  // Need to handle nested parens in args like (bigint | number)
  const deployRegex = new RegExp(
    `public static deploy\\((wallet: Wallet(?:,\\s*[^)]*(?:\\([^)]*\\)[^)]*)*?)?)\\)\\s*\\{[\\s\\S]*?return new DeployMethod<${fullContractName}>\\(PublicKeys\\.default\\(\\),\\s*wallet,\\s*${artifactConst},\\s*\\(instance,\\s*wallet\\)\\s*=>\\s*${fullContractName}\\.at\\(instance\\.address,\\s*wallet\\),\\s*Array\\.from\\(arguments\\)\\.slice\\((\\d+)\\)\\);?[\\s\\S]*?\\}`,
    'g'
  );
  
  content = content.replace(deployRegex, (match, fullArgs, sliceNum) => {
    const newSliceNum = parseInt(sliceNum) + 1;
    // Extract args after "wallet: Wallet"
    const argsMatch = fullArgs.match(/wallet: Wallet(?:,\s*(.+))?$/);
    const existingArgs = argsMatch && argsMatch[1] ? argsMatch[1].trim() : '';
    const argsSection = existingArgs ? `artifact: ContractArtifact, ${existingArgs}` : `artifact: ContractArtifact`;
    return `public static deploy(wallet: Wallet, ${argsSection}) {
    return new DeployMethod<${fullContractName}>(
      PublicKeys.default(),
      wallet,
      artifact,
      (instance, w) => ${fullContractName}.at(instance.address, artifact, w),
      Array.from(arguments).slice(${newSliceNum}),
    )
  }`;
  });
  
  // 6. Transform deployWithPublicKeys() method
  const deployWithPKRegex = new RegExp(
    `public static deployWithPublicKeys\\((publicKeys: PublicKeys,\\s*wallet: Wallet(?:,\\s*[^)]*(?:\\([^)]*\\)[^)]*)*?)?)\\)\\s*\\{[\\s\\S]*?return new DeployMethod<${fullContractName}>\\(publicKeys,\\s*wallet,\\s*${artifactConst},\\s*\\(instance,\\s*wallet\\)\\s*=>\\s*${fullContractName}\\.at\\(instance\\.address,\\s*wallet\\),\\s*Array\\.from\\(arguments\\)\\.slice\\((\\d+)\\)\\);?[\\s\\S]*?\\}`,
    'g'
  );
  
  content = content.replace(deployWithPKRegex, (match, fullArgs, sliceNum) => {
    const newSliceNum = parseInt(sliceNum) + 1;
    // Extract args after "wallet: Wallet"
    const argsMatch = fullArgs.match(/wallet: Wallet(?:,\s*(.+))?$/);
    const existingArgs = argsMatch && argsMatch[1] ? argsMatch[1].trim() : '';
    const argsSection = existingArgs ? `artifact: ContractArtifact, ${existingArgs}` : `artifact: ContractArtifact`;
    return `public static deployWithPublicKeys(
    publicKeys: PublicKeys,
    wallet: Wallet,
    ${argsSection},
  ) {
    return new DeployMethod<${fullContractName}>(
      publicKeys,
      wallet,
      artifact,
      (instance, w) => ${fullContractName}.at(instance.address, artifact, w),
      Array.from(arguments).slice(${newSliceNum}),
    )
  }`;
  });
  
  // 7. Transform deployWithOpts() method - more flexible pattern
  const deployWithOptsRegex = new RegExp(
    `public static deployWithOpts<M extends keyof ${fullContractName}\\['methods'\\]>\\([\\s\\S]*?opts:\\s*\\{\\s*publicKeys\\?:\\s*PublicKeys;\\s*method\\?:\\s*M;\\s*wallet:\\s*Wallet\\s*\\},[\\s\\S]*?\\.\\.\\.args:[\\s\\S]*?\\)[\\s\\S]*?\\{[\\s\\S]*?return new DeployMethod<${fullContractName}>\\([\\s\\S]*?opts\\.publicKeys[\\s\\S]*?PublicKeys\\.default\\(\\),[\\s\\S]*?opts\\.wallet,[\\s\\S]*?${artifactConst},[\\s\\S]*?\\(instance,\\s*wallet\\)[\\s\\S]*?${fullContractName}\\.at\\(instance\\.address,\\s*wallet\\),[\\s\\S]*?Array\\.from\\(arguments\\)\\.slice\\((\\d+)\\),[\\s\\S]*?opts\\.method[\\s\\S]*?['"]constructor['"],?[\\s\\S]*?\\);?[\\s\\S]*?\\}`,
    'g'
  );
  
  content = content.replace(deployWithOptsRegex, (match, sliceNum) => {
    return `public static deployWithOpts<M extends keyof ${fullContractName}["methods"]>(
    opts: { publicKeys?: PublicKeys; method?: M; wallet: Wallet; artifact: ContractArtifact },
    ...args: Parameters<${fullContractName}["methods"][M]>
  ) {
    return new DeployMethod<${fullContractName}>(
      opts.publicKeys ?? PublicKeys.default(),
      opts.wallet,
      opts.artifact,
      (instance, w) => ${fullContractName}.at(instance.address, opts.artifact, w),
      Array.from(arguments).slice(${sliceNum}),
      opts.method ?? "constructor",
    )
  }`;
  });
  
  // 8. Transform artifact getter
  content = content.replace(
    /public static get artifact\(\):\s*ContractArtifact\s*\{\s*\n?\s*return \w+ContractArtifact;?\s*\n?\s*\}/g,
    `public static get artifact(): ContractArtifact {
    return this.artifact
  }`
  );
  
  // 9. Transform artifactForPublic getter
  content = content.replace(
    /public static get artifactForPublic\(\):\s*ContractArtifact\s*\{\s*\n?\s*return loadContractArtifactForPublic\(\w+ContractArtifactJson as NoirCompiledContract\);?\s*\n?\s*\}/g,
    `public static get artifactForPublic(): ContractArtifact {
    return loadContractArtifactForPublic(this.artifact as unknown as NoirCompiledContract)
  }`
  );
  
  // 10. Clean up extra blank lines
  content = content.replace(/\n{3,}/g, '\n\n');
  
  // 11. Normalize quotes to double quotes for consistency
  content = content.replace(/'methods'/g, '"methods"');
  content = content.replace(/'selector'/g, '"selector"');
  content = content.replace(/'constructor'/g, '"constructor"');
  
  return content;
}

function main() {
  const args = process.argv.slice(2);
  
  if (args.length < 1) {
    console.error('Usage: node transform-artifact.js <input-file> [output-file]');
    process.exit(1);
  }
  
  const inputFile = args[0];
  const outputFile = args[1] || inputFile;
  
  if (!fs.existsSync(inputFile)) {
    console.error(`Error: Input file not found: ${inputFile}`);
    process.exit(1);
  }
  
  try {
    const content = fs.readFileSync(inputFile, 'utf8');
    
    // Check if file needs transformation by looking for:
    // 1. JSON import (ContractArtifactJson from)
    // 2. Artifact constant usage in deploy methods (XXXContractArtifact,)
    const needsTransform = 
      content.includes('ContractArtifactJson from') ||
      /\w+ContractArtifact,\s*\(instance,\s*wallet\)/.test(content);
    
    if (!needsTransform) {
      console.log(`Skipping ${path.basename(inputFile)} - already transformed`);
      process.exit(0);
    }
    
    const transformed = transformArtifact(content);
    fs.writeFileSync(outputFile, transformed, 'utf8');
    console.log(`Transformed: ${path.basename(inputFile)}`);
  } catch (error) {
    console.error(`Error transforming ${inputFile}: ${error.message}`);
    process.exit(1);
  }
}

main();
