// The Metal Shading Language source of the GPU MSM, compiled at run time by metal_msm.mm.
// A BN254 field element is 8 little-endian 32-bit limbs in Montgomery form (R = 2^256), the same
// bytes as barretenberg's 4 64-bit limbs. Points accumulate in XYZZ coordinates (x = X/ZZ, y = Y/ZZZ),
// with the formulas of the Explicit-Formulas Database for a = 0: madd-2008-s, add-2008-s and
// dbl-2008-s-1. ZZ = 0 is the point at infinity.
R"MSL(
#include <metal_stdlib>
using namespace metal;

struct F { uint v[8]; };
struct Aff { F x; F y; };
struct XYZZ { F x; F y; F zz; F zzz; };
struct Jac { F x; F y; F z; };

constant uint FQ_P[8] = { 0xd87cfd47u, 0x3c208c16u, 0x6871ca8du, 0x97816a91u,
                          0x8181585du, 0xb85045b6u, 0xe131a029u, 0x30644e72u };
constant uint FQ_ONE[8] = { 0xc58f0d9du, 0xd35d438du, 0xf5c70b3du, 0x0a78eb28u,
                            0x7879462cu, 0x666ea36fu, 0x9a07df2fu, 0x0e0a77c1u };
constant uint FQ_NP = 0xe4866389u;
constant uint FR_P[8] = { 0xf0000001u, 0x43e1f593u, 0x79b97091u, 0x2833e848u,
                          0x8181585du, 0xb85045b6u, 0xe131a029u, 0x30644e72u };
constant uint FR_NP = 0xefffffffu;

struct Params {
    uint n;            // scalars in this MSM
    uint c;            // bits of the narrow windows; the first `wide` windows have c + 1
    uint wide;
    uint num_windows;  // the widths add up to 255, so the top window never carries out
    uint nb;           // bucket slots per window, 2^(widest - 1) + 1; slot 0 is unused
    uint seg_len;      // schedule entries per accumulate thread
    uint num_segs;     // ceil(n / seg_len)
    uint groups;       // bucket groups per window in the window reduction
    uint point_offset; // index of the point that scalar 0 multiplies
};

inline bool is_zero(F a)
{
    uint o = 0;
    for (int i = 0; i < 8; ++i) o |= a.v[i];
    return o == 0;
}

inline F reduce_once(F a, constant uint* m)
{
    bool geq = true;
    for (int i = 7; i >= 0; --i) {
        if (a.v[i] != m[i]) { geq = a.v[i] > m[i]; break; }
    }
    if (geq) {
        uint borrow = 0;
        for (int i = 0; i < 8; ++i) {
            ulong d = ulong(a.v[i]) - ulong(m[i]) - ulong(borrow);
            a.v[i] = uint(d);
            borrow = uint(d >> 63);
        }
    }
    return a;
}

inline F fq_add(F a, F b)
{
    uint carry = 0;
    for (int i = 0; i < 8; ++i) {
        ulong s = ulong(a.v[i]) + ulong(b.v[i]) + ulong(carry);
        a.v[i] = uint(s);
        carry = uint(s >> 32);
    }
    return reduce_once(a, FQ_P);
}

inline F fq_sub(F a, F b)
{
    uint borrow = 0;
    for (int i = 0; i < 8; ++i) {
        ulong d = ulong(a.v[i]) - ulong(b.v[i]) - ulong(borrow);
        a.v[i] = uint(d);
        borrow = uint(d >> 63);
    }
    if (borrow != 0) {
        uint carry = 0;
        for (int i = 0; i < 8; ++i) {
            ulong s = ulong(a.v[i]) + ulong(FQ_P[i]) + ulong(carry);
            a.v[i] = uint(s);
            carry = uint(s >> 32);
        }
    }
    return a;
}

inline F fq_neg(F a)
{
    if (is_zero(a)) return a;
    F r;
    uint borrow = 0;
    for (int i = 0; i < 8; ++i) {
        ulong d = ulong(FQ_P[i]) - ulong(a.v[i]) - ulong(borrow);
        r.v[i] = uint(d);
        borrow = uint(d >> 63);
    }
    return r;
}

// CIOS Montgomery product a * b / 2^256 mod m, for a, b < 2m and m < 2^254. The result is below m.
inline F mont_mul(F a, F b, constant uint* m, uint np)
{
    uint t[10];
    for (int i = 0; i < 10; ++i) t[i] = 0;
    for (int i = 0; i < 8; ++i) {
        const ulong bi = ulong(b.v[i]);
        ulong carry = 0;
        for (int j = 0; j < 8; ++j) {
            ulong s = ulong(t[j]) + ulong(a.v[j]) * bi + carry;
            t[j] = uint(s);
            carry = s >> 32;
        }
        ulong s = ulong(t[8]) + carry;
        t[8] = uint(s);
        t[9] = uint(s >> 32);
        const ulong mm = ulong(t[0] * np);
        s = ulong(t[0]) + mm * ulong(m[0]);
        carry = s >> 32;
        for (int j = 1; j < 8; ++j) {
            s = ulong(t[j]) + mm * ulong(m[j]) + carry;
            t[j - 1] = uint(s);
            carry = s >> 32;
        }
        s = ulong(t[8]) + carry;
        t[7] = uint(s);
        t[8] = t[9] + uint(s >> 32);
    }
    F r;
    for (int i = 0; i < 8; ++i) r.v[i] = t[i];
    return reduce_once(r, m);
}

inline F fq_mul(F a, F b) { return mont_mul(a, b, FQ_P, FQ_NP); }
inline F fq_sqr(F a) { return mont_mul(a, a, FQ_P, FQ_NP); }

inline F fq_one()
{
    F r;
    for (int i = 0; i < 8; ++i) r.v[i] = FQ_ONE[i];
    return r;
}

inline XYZZ xyzz_inf()
{
    XYZZ r;
    for (int i = 0; i < 8; ++i) { r.x.v[i] = 0; r.y.v[i] = 0; r.zz.v[i] = 0; r.zzz.v[i] = 0; }
    return r;
}

inline bool xyzz_is_inf(XYZZ p) { return is_zero(p.zz); }

// mdbl-2008-s-1: twice an affine point.
inline XYZZ xyzz_dbl_aff(Aff q)
{
    F u = fq_add(q.y, q.y);
    F v = fq_sqr(u);
    F w = fq_mul(u, v);
    F s = fq_mul(q.x, v);
    F x2 = fq_sqr(q.x);
    F m = fq_add(fq_add(x2, x2), x2);
    XYZZ r;
    r.x = fq_sub(fq_sqr(m), fq_add(s, s));
    r.y = fq_sub(fq_mul(m, fq_sub(s, r.x)), fq_mul(w, q.y));
    r.zz = v;
    r.zzz = w;
    return r;
}

// dbl-2008-s-1
inline XYZZ xyzz_dbl(XYZZ p)
{
    if (xyzz_is_inf(p)) return p;
    F u = fq_add(p.y, p.y);
    F v = fq_sqr(u);
    F w = fq_mul(u, v);
    F s = fq_mul(p.x, v);
    F x2 = fq_sqr(p.x);
    F m = fq_add(fq_add(x2, x2), x2);
    XYZZ r;
    r.x = fq_sub(fq_sqr(m), fq_add(s, s));
    r.y = fq_sub(fq_mul(m, fq_sub(s, r.x)), fq_mul(w, p.y));
    r.zz = fq_mul(v, p.zz);
    r.zzz = fq_mul(w, p.zzz);
    return r;
}

// madd-2008-s: p + q for an affine q.
inline XYZZ xyzz_madd(XYZZ p, Aff q)
{
    if (xyzz_is_inf(p)) {
        XYZZ r;
        r.x = q.x;
        r.y = q.y;
        r.zz = fq_one();
        r.zzz = fq_one();
        return r;
    }
    F u2 = fq_mul(q.x, p.zz);
    F s2 = fq_mul(q.y, p.zzz);
    F pd = fq_sub(u2, p.x);
    F rd = fq_sub(s2, p.y);
    if (is_zero(pd)) {
        if (is_zero(rd)) return xyzz_dbl_aff(q);
        return xyzz_inf();
    }
    F pp = fq_sqr(pd);
    F ppp = fq_mul(pd, pp);
    F qq = fq_mul(p.x, pp);
    XYZZ r;
    r.x = fq_sub(fq_sub(fq_sqr(rd), ppp), fq_add(qq, qq));
    r.y = fq_sub(fq_mul(rd, fq_sub(qq, r.x)), fq_mul(p.y, ppp));
    r.zz = fq_mul(p.zz, pp);
    r.zzz = fq_mul(p.zzz, ppp);
    return r;
}

// add-2008-s
inline XYZZ xyzz_add(XYZZ p, XYZZ q)
{
    if (xyzz_is_inf(p)) return q;
    if (xyzz_is_inf(q)) return p;
    F u1 = fq_mul(p.x, q.zz);
    F u2 = fq_mul(q.x, p.zz);
    F s1 = fq_mul(p.y, q.zzz);
    F s2 = fq_mul(q.y, p.zzz);
    F pd = fq_sub(u2, u1);
    F rd = fq_sub(s2, s1);
    if (is_zero(pd)) {
        if (is_zero(rd)) return xyzz_dbl(p);
        return xyzz_inf();
    }
    F pp = fq_sqr(pd);
    F ppp = fq_mul(pd, pp);
    F qq = fq_mul(u1, pp);
    XYZZ r;
    r.x = fq_sub(fq_sub(fq_sqr(rd), ppp), fq_add(qq, qq));
    r.y = fq_sub(fq_mul(rd, fq_sub(qq, r.x)), fq_mul(s1, ppp));
    r.zz = fq_mul(fq_mul(p.zz, q.zz), pp);
    r.zzz = fq_mul(fq_mul(p.zzz, q.zzz), ppp);
    return r;
}

inline XYZZ xyzz_mul_small(XYZZ p, uint k)
{
    if (k == 0 || xyzz_is_inf(p)) return xyzz_inf();
    XYZZ r = p;
    for (int bit = 30 - int(clz(k)); bit >= 0; --bit) {
        r = xyzz_dbl(r);
        if (((k >> uint(bit)) & 1u) != 0) r = xyzz_add(r, p);
    }
    return r;
}

inline Aff load_point(device const Aff* points, uint index, bool negate)
{
    Aff q = points[index];
    q.x = reduce_once(q.x, FQ_P);
    q.y = reduce_once(q.y, FQ_P);
    if (negate) q.y = fq_neg(q.y);
    return q;
}

// Each scalar's signed window digits. digits[w * n + i] holds |d| with the sign in bit 31, or 0.
kernel void msm_decompose(device const F* scalars [[buffer(0)]],
                          device uint* digits [[buffer(1)]],
                          device atomic_uint* counts [[buffer(2)]],
                          constant Params& P [[buffer(3)]],
                          uint i [[thread_position_in_grid]])
{
    if (i >= P.n) return;
    F one;
    for (int k = 0; k < 8; ++k) one.v[k] = 0;
    one.v[0] = 1;
    const F s = mont_mul(scalars[i], one, FR_P, FR_NP);
    uint carry = 0;
    for (uint w = 0; w < P.num_windows; ++w) {
        const uint width = P.c + (w < P.wide ? 1u : 0u);
        const uint full = 1u << width;
        const uint mid = full >> 1;
        const uint bit = w * P.c + min(w, P.wide);
        const uint limb = bit >> 5;
        const uint off = bit & 31u;
        uint v = 0;
        if (limb < 8) {
            v = s.v[limb] >> off;
            if (off + width > 32 && limb + 1 < 8) v |= s.v[limb + 1] << (32 - off);
            v &= full - 1u;
        }
        v += carry;
        uint d = v;
        uint negative = 0;
        carry = 0;
        if (v > mid) {
            d = full - v;
            negative = 1;
            carry = 1;
        }
        uint packed = 0;
        if (d != 0) {
            packed = d | (negative << 31);
            atomic_fetch_add_explicit(&counts[w * P.nb + d], 1u, memory_order_relaxed);
        }
        digits[w * P.n + i] = packed;
    }
}

// Per window, the start of each bucket in the window's schedule. One threadgroup per window.
kernel void msm_scan(device const uint* counts [[buffer(0)]],
                     device uint* offsets [[buffer(1)]],
                     device uint* cursors [[buffer(2)]],
                     device uint* totals [[buffer(3)]],
                     constant Params& P [[buffer(4)]],
                     uint w [[threadgroup_position_in_grid]],
                     uint t [[thread_position_in_threadgroup]],
                     uint tpg [[threads_per_threadgroup]])
{
    threadgroup uint partial[256];
    const uint per = (P.nb + tpg - 1) / tpg;
    const uint lo = min(t * per, P.nb);
    const uint hi = min(lo + per, P.nb);
    device const uint* cw = counts + w * P.nb;
    uint sum = 0;
    for (uint b = lo; b < hi; ++b) sum += cw[b];
    partial[t] = sum;
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (t == 0) {
        uint acc = 0;
        for (uint k = 0; k < tpg; ++k) {
            const uint x = partial[k];
            partial[k] = acc;
            acc += x;
        }
        totals[w] = acc;
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    uint acc = partial[t];
    for (uint b = lo; b < hi; ++b) {
        offsets[w * P.nb + b] = acc;
        cursors[w * P.nb + b] = acc;
        acc += cw[b];
    }
}

// The window's schedule, bucket-contiguous: (point index | sign << 31, bucket).
kernel void msm_scatter(device const uint* digits [[buffer(0)]],
                        device atomic_uint* cursors [[buffer(1)]],
                        device uint2* sorted [[buffer(2)]],
                        constant Params& P [[buffer(3)]],
                        uint2 g [[thread_position_in_grid]])
{
    const uint i = g.x;
    const uint w = g.y;
    if (i >= P.n || w >= P.num_windows) return;
    const uint d = digits[w * P.n + i];
    if (d == 0) return;
    const uint b = d & 0x7fffffffu;
    const uint pos = atomic_fetch_add_explicit(&cursors[w * P.nb + b], 1u, memory_order_relaxed);
    sorted[w * P.n + pos] = uint2(i | (d & 0x80000000u), b);
}

// Each thread sums seg_len schedule entries, one run per bucket. A run that starts its bucket writes
// bucket_sums; the run a segment continues from the one before writes heads[segment].
kernel void msm_accumulate(device const Aff* points [[buffer(0)]],
                           device const uint2* sorted [[buffer(1)]],
                           device const uint* offsets [[buffer(2)]],
                           device const uint* totals [[buffer(3)]],
                           device XYZZ* bucket_sums [[buffer(4)]],
                           device XYZZ* heads [[buffer(5)]],
                           constant Params& P [[buffer(6)]],
                           uint2 g [[thread_position_in_grid]])
{
    const uint seg = g.x;
    const uint w = g.y;
    if (seg >= P.num_segs || w >= P.num_windows) return;
    const uint total = totals[w];
    const uint start = seg * P.seg_len;
    if (start >= total) return;
    const uint end = min(start + P.seg_len, total);
    device const uint2* list = sorted + w * P.n;
    const uint2 none = uint2(0u, 0xffffffffu);
    // Entry pos + 1's point loads while entry pos is added, to hide the gather's latency.
    uint2 run = list[start];
    Aff q = load_point(points, P.point_offset + (run.x & 0x7fffffffu), (run.x >> 31) != 0);
    uint run_start = start;
    XYZZ acc;
    acc.x = q.x;
    acc.y = q.y;
    acc.zz = fq_one();
    acc.zzz = acc.zz;
    uint2 next = start + 1 < end ? list[start + 1] : none;
    if (start + 1 < end) q = load_point(points, P.point_offset + (next.x & 0x7fffffffu), (next.x >> 31) != 0);
    for (uint pos = start + 1; pos <= end; ++pos) {
        const uint2 e = next;
        const Aff p = q;
        next = pos + 1 < end ? list[pos + 1] : none;
        if (pos + 1 < end) q = load_point(points, P.point_offset + (next.x & 0x7fffffffu), (next.x >> 31) != 0);
        if (e.y == run.y) {
            acc = xyzz_madd(acc, p);
            continue;
        }
        if (run_start == offsets[w * P.nb + run.y]) {
            bucket_sums[w * P.nb + run.y] = acc;
        } else {
            heads[w * P.num_segs + seg] = acc;
        }
        run = e;
        run_start = pos;
        acc.x = p.x;
        acc.y = p.y;
        acc.zz = fq_one();
        acc.zzz = acc.zz;
    }
}

// Adds the heads of the segments a bucket runs into.
kernel void msm_bucket_finish(device const uint* counts [[buffer(0)]],
                              device const uint* offsets [[buffer(1)]],
                              device XYZZ* bucket_sums [[buffer(2)]],
                              device const XYZZ* heads [[buffer(3)]],
                              constant Params& P [[buffer(4)]],
                              uint2 g [[thread_position_in_grid]])
{
    const uint b = g.x;
    const uint w = g.y;
    if (b == 0 || b >= P.nb || w >= P.num_windows) return;
    const uint cnt = counts[w * P.nb + b];
    if (cnt == 0) return;
    const uint off = offsets[w * P.nb + b];
    const uint s0 = off / P.seg_len;
    const uint s1 = (off + cnt - 1) / P.seg_len;
    if (s0 == s1) return;
    XYZZ acc = bucket_sums[w * P.nb + b];
    for (uint s = s0 + 1; s <= s1; ++s) acc = xyzz_add(acc, heads[w * P.num_segs + s]);
    bucket_sums[w * P.nb + b] = acc;
}

// Sum over a group of buckets [lo, hi] of b * B_b, by a running sum from the top bucket down.
kernel void msm_window_groups(device const XYZZ* bucket_sums [[buffer(0)]],
                              device XYZZ* group_sums [[buffer(1)]],
                              constant Params& P [[buffer(2)]],
                              uint2 g [[thread_position_in_grid]])
{
    const uint grp = g.x;
    const uint w = g.y;
    if (grp >= P.groups || w >= P.num_windows) return;
    const uint m = P.nb - 1;
    const uint lo = 1 + (grp * m) / P.groups;
    const uint hi = ((grp + 1) * m) / P.groups;
    XYZZ run = xyzz_inf();
    XYZZ tot = xyzz_inf();
    for (uint b = hi; b >= lo; --b) {
        run = xyzz_add(run, bucket_sums[w * P.nb + b]);
        tot = xyzz_add(tot, run);
    }
    // tot = sum of (b - lo + 1) B_b; the window wants sum of b B_b.
    group_sums[w * P.groups + grp] = xyzz_add(tot, xyzz_mul_small(run, lo - 1));
}

// One threadgroup per window adds its groups and writes the window's sum as a Jacobian point:
// (X ZZ, Y ZZZ, ZZ), since ZZ^3 = ZZZ^2.
kernel void msm_window_combine(device const XYZZ* group_sums [[buffer(0)]],
                               device Jac* out [[buffer(1)]],
                               constant Params& P [[buffer(2)]],
                               uint w [[threadgroup_position_in_grid]],
                               uint t [[thread_position_in_threadgroup]],
                               uint tpg [[threads_per_threadgroup]])
{
    threadgroup XYZZ shared[128];
    XYZZ acc = group_sums[w * P.groups + t];
    for (uint g = t + tpg; g < P.groups; g += tpg) acc = xyzz_add(acc, group_sums[w * P.groups + g]);
    shared[t] = acc;
    threadgroup_barrier(mem_flags::mem_threadgroup);
    for (uint stride = tpg / 2; stride > 0; stride >>= 1) {
        if (t < stride) shared[t] = xyzz_add(shared[t], shared[t + stride]);
        threadgroup_barrier(mem_flags::mem_threadgroup);
    }
    if (t == 0) {
        const XYZZ s = shared[0];
        Jac j;
        if (xyzz_is_inf(s)) {
            for (int i = 0; i < 8; ++i) { j.x.v[i] = 0; j.y.v[i] = 0; j.z.v[i] = 0; }
        } else {
            j.x = fq_mul(s.x, s.zz);
            j.y = fq_mul(s.y, s.zzz);
            j.z = s.zz;
        }
        out[w] = j;
    }
}
)MSL"
