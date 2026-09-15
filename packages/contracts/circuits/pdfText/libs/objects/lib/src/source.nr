//! Bytes a proof reads objects out of: the file itself, or a buffer an object stream inflated to.
//!
//! Every read is at a witnessed position, so the array is a ROM and a read is one lookup. Reads
//! past `len` return zero, which no PDF token is made of, so a window opened near the end closes
//! every token it holds.

/// A bounded byte array with a live length.
pub struct Source<let N: u32> {
    pub bytes: [u8; N],
    pub len: u32,
}

impl<let N: u32> Source<N> {
    pub fn new(bytes: [u8; N], len: u32) -> Self {
        assert(len <= N, "source longer than its bound");
        Source { bytes, len }
    }

    /// The byte at `at`, or zero past the live length.
    pub fn at(self, at: u32) -> u8 {
        if at < self.len {
            self.bytes[at]
        } else {
            0
        }
    }

    /// The byte at `at`, for a caller that has shown `at` is inside the live length.
    pub fn raw(self, at: u32) -> u8 {
        self.bytes[at]
    }

    /// `W` bytes from `at`, zero past the live length.
    pub fn window<let W: u32>(self, at: u32) -> [u8; W] {
        let mut out: [u8; W] = [0; W];
        for i in 0..W {
            out[i] = self.at(at + i);
        }
        out
    }
}
