// Mock for Node.js "stream" module
// Required by @aztec/bb.js CRS code (never actually used on mobile — native prover bypasses it)

class Stream {}
class Readable extends Stream {}
class Writable extends Stream {}
class Duplex extends Stream {}
class Transform extends Stream {}
class PassThrough extends Stream {}

module.exports = {
  Stream,
  Readable,
  Writable,
  Duplex,
  Transform,
  PassThrough,
  pipeline: function () {},
  finished: function () {},
  promises: {
    pipeline: function () {},
    finished: function () {},
  },
}
