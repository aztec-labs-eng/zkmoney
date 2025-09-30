const { Buffer } = require('buffer');

// Test how we serialize the index
const index = 5;

// Our current approach
const buf1 = Buffer.allocUnsafe(4);
buf1.writeUInt32BE(index, 0);
console.log('Our approach (writeUInt32BE):', buf1.toString('hex'), buf1);

// numToUInt32BE approach
function numToUInt32BE(n, bufferSize = 4) {
  const buf = new Uint8Array(bufferSize);
  new DataView(buf.buffer).setUint32(buf.byteLength - 4, n, false);
  return buf;
}

const buf2 = numToUInt32BE(index);
console.log('numToUInt32BE approach:     ', Buffer.from(buf2).toString('hex'), Buffer.from(buf2));

// Are they equal?
console.log('Equal?', buf1.equals(Buffer.from(buf2)));
