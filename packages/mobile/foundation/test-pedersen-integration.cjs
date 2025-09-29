#!/usr/bin/env node

// Simple test for pedersen integration with bb-rn.js
// This bypasses TypeScript and import issues

const { execSync } = require('child_process');
const path = require('path');

async function testPedersenIntegration() {
  console.log('Testing Pedersen CLI integration...\n');

  try {
    // Test 1: Pedersen hash
    console.log('Test 1: Pedersen hash');
    const pedersenRequest = {
      functionName: 'pedersen_hash',
      args: [
        Buffer.from('Hello').toString('base64'),
        Buffer.from([0, 0, 0, 0]).toString('base64') // index = 0
      ]
    };

    const bbSwiftPath = path.resolve(__dirname, '../bb-swift');
    const requestJson = JSON.stringify(pedersenRequest);
    
    const result = execSync(
      `echo '${requestJson}' | BBSWIFT_USE_LOCAL_BUILD=1 swift run bb-cli-tester`,
      {
        cwd: bbSwiftPath,
        encoding: 'utf8',
        timeout: 10000
      }
    );

    console.log('✅ Pedersen hash result:', result.trim());

    // Test 2: Pedersen commit
    console.log('\nTest 2: Pedersen commit');
    const commitRequest = {
      functionName: 'pedersen_commit',
      args: [
        Buffer.from('Hello').toString('base64'),
        Buffer.from([0, 0, 0, 0]).toString('base64') // index = 0
      ]
    };

    const commitResult = execSync(
      `echo '${JSON.stringify(commitRequest)}' | BBSWIFT_USE_LOCAL_BUILD=1 swift run bb-cli-tester`,
      {
        cwd: bbSwiftPath,
        encoding: 'utf8',
        timeout: 10000
      }
    );

    console.log('✅ Pedersen commit result:', commitResult.trim());

    console.log('\n🎉 All tests passed! The CLI integration works correctly.');

  } catch (error) {
    console.error('❌ Test failed:', error.message);
    if (error.stdout) console.log('stdout:', error.stdout);
    if (error.stderr) console.log('stderr:', error.stderr);
    process.exit(1);
  }
}

testPedersenIntegration();
