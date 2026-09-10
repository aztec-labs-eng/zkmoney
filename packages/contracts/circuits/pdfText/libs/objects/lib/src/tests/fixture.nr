//! A PDF built from parts, so a test can say what its bytes are and where everything sits.
//!
//! Streams are zlib-wrapped stored blocks, which is a shape the inflate lane accepts and a test
//! can write without a compressor: `stored` builds both the bytes and the witness.

use crate::document::{
    CMAP_B, CMAP_C, CMAP_P, CMAP_T, FONTS_MAX, MAX_PAGES, OBJSTM_B, OBJSTM_C, OBJSTM_P, OBJSTM_T,
    ObjectsWitness,
};
use inflate::header::{BlockWitness, MAX_CL_TOKENS};
use inflate::InflateWitness;

pub global FILE: u32 = 4096;

pub struct Builder {
    pub bytes: [u8; FILE],
    pub len: u32,
    /// Header offset of each object, by number, for the cross-reference table.
    pub at: [u32; 32],
}

pub fn builder() -> Builder {
    Builder { bytes: [0; FILE], len: 0, at: [0; 32] }
}

impl Builder {
    pub fn text<let N: u32>(&mut self, s: str<N>) {
        let b = s.as_bytes();
        for i in 0..N {
            self.bytes[self.len + i] = b[i];
        }
        self.len += N;
    }

    pub fn raw<let N: u32>(&mut self, b: [u8; N], n: u32) {
        for i in 0..N {
            if i < n {
                self.bytes[self.len + i] = b[i];
            }
        }
        self.len += n;
    }

    pub fn number(&mut self, n: u32) {
        let mut digits: [u8; 10] = [0; 10];
        let mut count: u32 = 0;
        let mut v = n;
        if v == 0 {
            digits[0] = 48;
            count = 1;
        }
        for _ in 0..10 {
            if v > 0 {
                digits[count] = 48 + (v % 10) as u8;
                v /= 10;
                count += 1;
            }
        }
        for i in 0..10 {
            if i < count {
                self.bytes[self.len + i] = digits[count - 1 - i];
            }
        }
        self.len += count;
    }

    /// `<num> 0 obj\n`, recording where it starts.
    pub fn obj(&mut self, num: u32) {
        self.at[num] = self.len;
        self.number(num);
        self.text(" 0 obj\n");
    }

    pub fn endobj(&mut self) {
        self.text("\nendobj\n");
    }

    /// A stream object holding `data`, Flate-filtered.
    pub fn stream<let N: u32>(&mut self, num: u32, data: [u8; N], n: u32) {
        self.obj(num);
        self.text("<< /Filter /FlateDecode /Length ");
        self.number(n);
        self.text(" >>\nstream\n");
        self.raw(data, n);
        self.text("\nendstream\nendobj\n");
    }

    /// A classic cross-reference table over objects `1..=last`, the trailer, and `startxref`.
    pub fn finish(&mut self, last: u32, root: u32) {
        let xref = self.len;
        self.text("xref\n0 ");
        self.number(last + 1);
        self.text("\n0000000000 65535 f \n");
        for n in 1..32 {
            if n <= last {
                let mut d: [u8; 10] = [48; 10];
                let mut v = self.at[n];
                for i in 0..10 {
                    d[9 - i] = 48 + (v % 10) as u8;
                    v /= 10;
                }
                self.raw(d, 10);
                self.text(" 00000 n \n");
            }
        }
        self.text("trailer\n<< /Size ");
        self.number(last + 1);
        self.text(" /Root ");
        self.number(root);
        self.text(" 0 R >>\nstartxref\n");
        self.number(xref);
        self.text("\n%%EOF\n");
    }
}

/// A zlib stream holding `p` as one stored block, and the witness that inflates it.
pub fn stored<let C: u32, let P: u32, let T: u32, let B: u32, let N: u32>(
    p: [u8; N],
    n: u32,
) -> (InflateWitness<C, P, T, B>, [u8; C], u32) {
    let mut c: [u8; C] = [0; C];
    c[0] = 0x78;
    c[1] = 0x01;
    c[2] = 0x01;
    c[3] = (n % 256) as u8;
    c[4] = (n / 256) as u8;
    c[5] = 255 - c[3];
    c[6] = 255 - c[4];
    let mut plain: [u8; P] = [0; P];
    let mut sym: [u32; T] = [0; T];
    for i in 0..N {
        if i < n {
            c[7 + i] = p[i];
            plain[i] = p[i];
            sym[i] = p[i] as u32;
        }
    }
    // A four-byte adler32 the walk never reads.
    let len = 7 + n + 4;
    let idle = BlockWitness { eob_bit: 0, token_count: 0, cl_token_count: 0, cl_sym: [0; MAX_CL_TOKENS] };
    let mut blocks: [BlockWitness; B] = [idle; B];
    blocks[0] = BlockWitness { eob_bit: 56 + 8 * n, token_count: n, cl_token_count: 0, cl_sym: [0; MAX_CL_TOKENS] };
    let w = InflateWitness {
        c,
        start_bit: 16,
        end_byte: 7 + n,
        p: plain,
        p_len: n,
        n_blocks: 1,
        blocks,
        n_tokens: n,
        tok_sym: sym,
        tok_dist_sym: [0; T],
        tok_block: [0; T],
    };
    (w, c, len)
}

pub fn no_cmap() -> InflateWitness<CMAP_C, CMAP_P, CMAP_T, CMAP_B> {
    let (w, _, _) = stored::<CMAP_C, CMAP_P, CMAP_T, CMAP_B, 1>([0], 0);
    w
}

pub fn no_objstm() -> InflateWitness<OBJSTM_C, OBJSTM_P, OBJSTM_T, OBJSTM_B> {
    let (w, _, _) = stored::<OBJSTM_C, OBJSTM_P, OBJSTM_T, OBJSTM_B, 1>([0], 0);
    w
}

pub fn witness(b: Builder) -> ObjectsWitness<FILE> {
    ObjectsWitness {
        file: b.bytes,
        file_len: b.len,
        objstm_used: false,
        objstm: no_objstm(),
        cmaps: [no_cmap(); FONTS_MAX],
        content_commit: [0; MAX_PAGES],
    }
}
