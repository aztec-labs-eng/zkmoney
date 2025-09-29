#!/usr/bin/env node

// Simple integration test for bb-rn.js CLI integration
// This bypasses Jest configuration issues

const { execSync } = require('child_process');
const path = require('path');

async function testPedersenIntegration() {
  console.log('Testing bb-rn.js CLI integration...\n');

  try {
    // Test 1: Simple blake2s hash
    console.log('Test 1: Blake2s hash');
    const blake2sRequest = {
      functionName: 'blake2s',
      args: [Buffer.from('Hello World').toString('base64')]
    };

    const bbSwiftPath = path.resolve(__dirname, '../bb-swift');
    const requestJson = JSON.stringify(blake2sRequest);
    
    const result = execSync(
      `echo '${requestJson}' | BBSWIFT_USE_LOCAL_BUILD=1 swift run bb-cli-tester`,
      {
        cwd: bbSwiftPath,
        encoding: 'utf8',
        timeout: 30000
      }
    );

    const response = JSON.parse(result.trim());
    
    if (response.error) {
      throw new Error(`CLI Error: ${response.error}`);
    }

    console.log('✅ Blake2s result:', response.result.substring(0, 20) + '...');

    // Test 2: Pedersen hash
    console.log('\nTest 2: Pedersen hash');
    
    // Create two 32-byte field elements (all zeros for simplicity)
    const field1 = Buffer.alloc(32, 0).toString('base64');
    const field2 = Buffer.alloc(32, 1).toString('base64'); // Second field with value 1
    
    // Concatenate the fields as bb-swift expects
    const combinedFields = Buffer.concat([
      Buffer.alloc(32, 0),
      Buffer.alloc(32, 1)
    ]).toString('base64');
    
    const pedersenRequest = {
      functionName: 'pedersen_hash',
      args: [combinedFields, Buffer.from([0, 0, 0, 0]).toString('base64')] // hash index 0
    };

    const pedersenJson = JSON.stringify(pedersenRequest);
    
    const pedersenResult = execSync(
      `echo '${pedersenJson}' | BBSWIFT_USE_LOCAL_BUILD=1 swift run bb-cli-tester`,
      {
        cwd: bbSwiftPath,
        encoding: 'utf8',
        timeout: 30000
      }
    );

    const pedersenResponse = JSON.parse(pedersenResult.trim());
    
    if (pedersenResponse.error) {
      throw new Error(`CLI Error: ${pedersenResponse.error}`);
    }

    console.log('✅ Pedersen hash result:', pedersenResponse.result.substring(0, 20) + '...');

    // Test 3: Poseidon hash
    console.log('\nTest 3: Poseidon2 hash');
    
    // Create 4 field elements (32 bytes each) for poseidon permutation input
    const poseidonInput = Buffer.concat([
      Buffer.alloc(32, 0),
      Buffer.alloc(32, 1),
      Buffer.alloc(32, 2),
      Buffer.alloc(32, 3)
    ]).toString('base64');
    
    const poseidonRequest = {
      functionName: 'poseidon2_hash',
      args: [poseidonInput]
    };

    const poseidonJson = JSON.stringify(poseidonRequest);
    
    const poseidonResult = execSync(
      `echo '${poseidonJson}' | BBSWIFT_USE_LOCAL_BUILD=1 swift run bb-cli-tester`,
      {
        cwd: bbSwiftPath,
        encoding: 'utf8',
        timeout: 30000
      }
    );

    const poseidonResponse = JSON.parse(poseidonResult.trim());
    
    if (poseidonResponse.error) {
      throw new Error(`CLI Error: ${poseidonResponse.error}`);
    }

    console.log('✅ Poseidon2 hash result:', poseidonResponse.result.substring(0, 20) + '...');

    console.log('\n🎉 All tests passed! bb-rn.js CLI integration is working correctly.');

  } catch (error) {
    console.error('❌ Test failed:', error.message);
    process.exit(1);
  }
}

// Run the test
testPedersenIntegration(); 