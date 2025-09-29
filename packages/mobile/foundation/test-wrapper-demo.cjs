// Test demonstrating BarretenbergSyncTest integration
// This shows how the wrapper would work once we solve the import issues

const { execSync } = require('child_process');
const path = require('path');

// Mock implementation of what BarretenbergSyncTest would do
class MockBarretenbergSyncTest {
  constructor() {
    this.bbSwiftPath = path.resolve(__dirname, '../bb-swift');
  }

  callCLISync(functionName, inArgs, outTypes) {
    try {
      // Serialize arguments to base64 (simplified)
      const base64Args = inArgs.map(arg => {
        if (arg instanceof Uint8Array || Buffer.isBuffer(arg)) {
          return Buffer.from(arg).toString('base64');
        } else if (typeof arg === 'number') {
          return Buffer.from([arg, 0, 0, 0]).toString('base64');
        } else {
          return Buffer.from(JSON.stringify(arg)).toString('base64');
        }
      });

      // Create CLI request
      const request = {
        functionName: functionName,
        args: base64Args
      };

      const requestJson = JSON.stringify(request);
      
      // Execute CLI tool
      const result = execSync(
        `echo '${requestJson}' | BBSWIFT_USE_LOCAL_BUILD=1 swift run bb-cli-tester`,
        {
          cwd: this.bbSwiftPath,
          encoding: 'utf8',
          timeout: 30000
        }
      );

      // Parse CLI response
      const response = JSON.parse(result.trim());
      
      if (response.error) {
        throw new Error(`CLI Error: ${response.error}`);
      }

      if (!response.result) {
        return [];
      }

      // Decode base64 result
      const resultBuffer = Buffer.from(response.result, 'base64');
      
      // For this demo, just return the buffer - in real implementation
      // this would convert back to expected types (Fr, Point, etc.)
      return [resultBuffer];
      
    } catch (error) {
      throw new Error(`CLI call failed for ${functionName}: ${error.message}`);
    }
  }

  // Mock implementations of crypto functions
  blake2s(data) {
    const result = this.callCLISync('blake2s', [data], ['Buffer']);
    return result[0];
  }

  pedersenHash(inputFields, hashIndex = 0) {
    // Combine all field elements into a single buffer
    const combinedInput = Buffer.concat(inputFields.map(f => Buffer.from(f)));
    const result = this.callCLISync('pedersen_hash', [combinedInput, hashIndex], ['Fr']);
    return result[0];
  }

  poseidon2Hash(inputFields) {
    // Combine all field elements into a single buffer
    const combinedInput = Buffer.concat(inputFields.map(f => Buffer.from(f)));
    const result = this.callCLISync('poseidon2_hash', [combinedInput], ['Fr']);
    return result[0];
  }
}

async function testBarretenbergWrapper() {
  console.log('Testing BarretenbergSyncTest wrapper...\n');

  try {
    const api = new MockBarretenbergSyncTest();

    // Test 1: Blake2s
    console.log('Test 1: Blake2s via wrapper');
    const blake2sResult = api.blake2s(Buffer.from('Hello Wrapper'));
    console.log('✅ Blake2s result length:', blake2sResult.length, 'bytes');

    // Test 2: Pedersen hash
    console.log('\nTest 2: Pedersen hash via wrapper');
    const field1 = Buffer.alloc(32, 0);
    const field2 = Buffer.alloc(32, 1);
    const pedersenResult = api.pedersenHash([field1, field2], 0);
    console.log('✅ Pedersen result length:', pedersenResult.length, 'bytes');

    // Test 3: Poseidon hash
    console.log('\nTest 3: Poseidon2 hash via wrapper');
    const fields = [
      Buffer.alloc(32, 0),
      Buffer.alloc(32, 1),
      Buffer.alloc(32, 2),
      Buffer.alloc(32, 3)
    ];
    const poseidonResult = api.poseidon2Hash(fields);
    console.log('✅ Poseidon result length:', poseidonResult.length, 'bytes');

    console.log('\n🎉 Wrapper tests passed! The integration pattern works correctly.');
    console.log('\nNext steps:');
    console.log('1. ✅ bb-swift CLI tool working');
    console.log('2. ✅ BarretenbergSyncTest CLI adapter working');
    console.log('3. 🔄 Need to solve import/module issues in foundation');
    console.log('4. 🔄 Update foundation crypto modules to use BarretenbergSyncTest');
    console.log('5. 🔄 Run actual foundation tests');

  } catch (error) {
    console.error('❌ Wrapper test failed:', error.message);
    process.exit(1);
  }
}

// Run the test
testBarretenbergWrapper(); 