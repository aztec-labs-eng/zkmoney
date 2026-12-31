// The Metal host of the GPU MSM (metal_msm.h). It compiles msm_kernels.inc once, keeps the last
// point table on the GPU, and encodes one Pippenger pipeline per job into a single command buffer.
// It uses no C++ standard library, so it links beside a barretenberg built with another one.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "metal_msm.h"

static const char* const kSource =
#include "msm_kernels.inc"
    ;

// Must match `struct Params` in msm_kernels.inc.
typedef struct {
    uint32_t n, c, wide, num_windows, nb, seg_len, num_segs, groups, point_offset;
} Params;

enum { kDecompose, kScan, kScatter, kAccumulate, kBucketFinish, kWindowGroups, kWindowCombine, kNumKernels };
static const char* const kKernelNames[kNumKernels] = {
    "msm_decompose",     "msm_scan",          "msm_scatter",        "msm_accumulate",
    "msm_bucket_finish", "msm_window_groups", "msm_window_combine",
};

static const size_t kXyzzBytes = 128;
static const size_t kJacBytes = 96;

static id<MTLDevice> g_device;
static id<MTLCommandQueue> g_queue;
static id<MTLComputePipelineState> g_kernels[kNumKernels];
static int g_ready;

static pthread_mutex_t g_points_lock = PTHREAD_MUTEX_INITIALIZER;
static id<MTLBuffer> g_points;
static const void* g_points_source;
static uint64_t g_points_count;

static uint32_t env_u32(const char* name, uint32_t fallback)
{
    const char* v = getenv(name);
    return (v != NULL && *v != 0) ? (uint32_t)strtoul(v, NULL, 10) : fallback;
}

static void setup(void)
{
    @autoreleasepool {
        g_device = MTLCreateSystemDefaultDevice();
        if (g_device == nil) {
            return;
        }
        NSError* error = nil;
        id<MTLLibrary> library = [g_device newLibraryWithSource:[NSString stringWithUTF8String:kSource]
                                                        options:nil
                                                          error:&error];
        if (library == nil) {
            fprintf(stderr, "bb metal msm: kernels did not compile: %s\n", error.localizedDescription.UTF8String);
            return;
        }
        for (int k = 0; k < kNumKernels; ++k) {
            id<MTLFunction> fn = [library newFunctionWithName:[NSString stringWithUTF8String:kKernelNames[k]]];
            g_kernels[k] = fn == nil ? nil : [g_device newComputePipelineStateWithFunction:fn error:&error];
            if (g_kernels[k] == nil) {
                fprintf(stderr, "bb metal msm: no pipeline for %s\n", kKernelNames[k]);
                return;
            }
        }
        g_queue = [g_device newCommandQueue];
    }
}

int bb_metal_msm_available(void)
{
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      setup();
      // One release store, so a thread that sees the flag also sees the pipelines and the queue.
      __atomic_store_n(&g_ready, g_queue != nil ? 1 : 0, __ATOMIC_RELEASE);
    });
    return __atomic_load_n(&g_ready, __ATOMIC_ACQUIRE);
}

void bb_metal_msm_prepare(void)
{
    static dispatch_once_t once;
    dispatch_once(&once, ^{
      dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        bb_metal_msm_available();
      });
    });
}

// The point table on the GPU: one copy, made again when the caller's table moves or grows.
static id<MTLBuffer> points_buffer(const void* points, uint64_t num_points)
{
    pthread_mutex_lock(&g_points_lock);
    if (g_points == nil || g_points_source != points || g_points_count < num_points) {
        g_points = [g_device newBufferWithBytes:points length:num_points * 64 options:MTLResourceStorageModeShared];
        g_points_source = points;
        g_points_count = num_points;
    }
    id<MTLBuffer> result = g_points;
    pthread_mutex_unlock(&g_points_lock);
    return result;
}

static uint32_t window_bits_for(uint64_t n)
{
    const uint32_t forced = env_u32("BB_METAL_MSM_C", 0);
    if (forced >= 8 && forced <= 16) {
        return forced;
    }
    uint32_t log_n = 0;
    while ((1ULL << (log_n + 1)) <= n) {
        ++log_n;
    }
    // ponytail: measured best on an M5 Pro GPU: 11 bits to 2^16 points, 13 at 2^18. Tune per GPU.
    const uint32_t c = log_n > 5 ? log_n - 5 : 11;
    return c < 11 ? 11 : (c > 16 ? 16 : c);
}

static Params params_for(uint64_t n, uint64_t point_offset, uint32_t groups)
{
    Params p;
    p.n = (uint32_t)n;
    // Spread 255 bits evenly: a short top window would send most points to a few buckets.
    const uint32_t target = window_bits_for(n);
    p.num_windows = (255 + target - 1) / target;
    p.c = 255 / p.num_windows;
    p.wide = 255 % p.num_windows;
    p.nb = (1u << (p.c + (p.wide > 0 ? 1 : 0) - 1)) + 1;
    p.seg_len = env_u32("BB_METAL_MSM_SEG", 32);
    if (p.seg_len == 0) {
        p.seg_len = 32;
    }
    p.num_segs = (uint32_t)((n + p.seg_len - 1) / p.seg_len);
    p.groups = groups;
    p.point_offset = (uint32_t)point_offset;
    return p;
}

static void dispatch_1d(id<MTLComputeCommandEncoder> enc, int kernel, NSUInteger count)
{
    const NSUInteger width = MIN((NSUInteger)256, g_kernels[kernel].maxTotalThreadsPerThreadgroup);
    [enc dispatchThreads:MTLSizeMake(count, 1, 1) threadsPerThreadgroup:MTLSizeMake(width, 1, 1)];
}

static void dispatch_2d(id<MTLComputeCommandEncoder> enc, int kernel, NSUInteger x, NSUInteger y)
{
    const NSUInteger width = MIN((NSUInteger)64, g_kernels[kernel].maxTotalThreadsPerThreadgroup);
    [enc dispatchThreads:MTLSizeMake(x, y, 1) threadsPerThreadgroup:MTLSizeMake(width, 1, 1)];
}

@interface BBMetalMsmBatch : NSObject
@property(nonatomic, strong) id<MTLCommandBuffer> commands;
@property(nonatomic, strong) NSMutableArray<id<MTLBuffer>>* outputs;
@property(nonatomic, strong) NSMutableData* params;
@end
@implementation BBMetalMsmBatch
@end

void* bb_metal_msm_submit(const void* points, uint64_t num_points, const bb_metal_msm_job* jobs, uint64_t num_jobs)
{
    // Never waits for the kernels: an MSM before they compile stays on the CPU.
    if (__atomic_load_n(&g_ready, __ATOMIC_ACQUIRE) == 0 || num_jobs == 0) {
        return NULL;
    }
    @autoreleasepool {
        // The window combine folds the groups into a power-of-two threadgroup of at most 128 threads.
        uint32_t groups = env_u32("BB_METAL_MSM_GROUPS", 128);
        while (groups > 1 && (groups > 4096 || (groups & (groups - 1)) != 0)) {
            groups >>= 1;
        }
        uint32_t combine_threads = MIN(groups, 128u);
        while (combine_threads > g_kernels[kWindowCombine].maxTotalThreadsPerThreadgroup) {
            combine_threads >>= 1;
        }

        // One scratch set, sized for the largest job; the jobs run in order on the queue.
        size_t digits_bytes = 0, bucket_slots = 0, heads_bytes = 0, groups_bytes = 0, totals_bytes = 0;
        for (uint64_t j = 0; j < num_jobs; ++j) {
            if (jobs[j].n == 0 || jobs[j].n >= (1ULL << 31) || jobs[j].point_offset + jobs[j].n > num_points) {
                return NULL;
            }
            const Params p = params_for(jobs[j].n, jobs[j].point_offset, groups);
            digits_bytes = MAX(digits_bytes, (size_t)p.num_windows * p.n * 4);
            bucket_slots = MAX(bucket_slots, (size_t)p.num_windows * p.nb);
            heads_bytes = MAX(heads_bytes, (size_t)p.num_windows * p.num_segs * kXyzzBytes);
            groups_bytes = MAX(groups_bytes, (size_t)p.num_windows * p.groups * kXyzzBytes);
            totals_bytes = MAX(totals_bytes, (size_t)p.num_windows * 4);
        }
        id<MTLBuffer> point_table = points_buffer(points, num_points);
        const MTLResourceOptions gpu_only = MTLResourceStorageModePrivate;
        id<MTLBuffer> digits = [g_device newBufferWithLength:digits_bytes options:gpu_only];
        id<MTLBuffer> sorted = [g_device newBufferWithLength:digits_bytes * 2 options:gpu_only];
        id<MTLBuffer> counts = [g_device newBufferWithLength:bucket_slots * 4 options:gpu_only];
        id<MTLBuffer> offsets = [g_device newBufferWithLength:bucket_slots * 4 options:gpu_only];
        id<MTLBuffer> cursors = [g_device newBufferWithLength:bucket_slots * 4 options:gpu_only];
        id<MTLBuffer> totals = [g_device newBufferWithLength:totals_bytes options:gpu_only];
        id<MTLBuffer> bucket_sums = [g_device newBufferWithLength:bucket_slots * kXyzzBytes options:gpu_only];
        id<MTLBuffer> heads = [g_device newBufferWithLength:heads_bytes options:gpu_only];
        id<MTLBuffer> group_sums = [g_device newBufferWithLength:groups_bytes options:gpu_only];
        if (point_table == nil || digits == nil || sorted == nil || counts == nil || offsets == nil || cursors == nil ||
            totals == nil || bucket_sums == nil || heads == nil || group_sums == nil) {
            return NULL;
        }

        BBMetalMsmBatch* batch = [BBMetalMsmBatch new];
        batch.commands = [g_queue commandBuffer];
        batch.outputs = [NSMutableArray arrayWithCapacity:num_jobs];
        batch.params = [NSMutableData dataWithLength:num_jobs * sizeof(Params)];
        Params* all_params = (Params*)batch.params.mutableBytes;

        // BB_METAL_MSM_PROFILE=1 runs each stage in its own command buffer and prints its GPU time.
        const bool profile = env_u32("BB_METAL_MSM_PROFILE", 0) != 0;
        __block id<MTLCommandBuffer> cb = batch.commands;
        void (^stage)(const char*, void (^)(id<MTLComputeCommandEncoder>)) =
            ^(const char* name, void (^body)(id<MTLComputeCommandEncoder>)) {
              id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
              body(enc);
              [enc endEncoding];
              if (profile) {
                  [cb commit];
                  [cb waitUntilCompleted];
                  fprintf(stderr, "  %-14s %8.3f ms\n", name, (cb.GPUEndTime - cb.GPUStartTime) * 1e3);
                  cb = [g_queue commandBuffer];
              }
            };

        for (uint64_t j = 0; j < num_jobs; ++j) {
            const Params p = params_for(jobs[j].n, jobs[j].point_offset, groups);
            all_params[j] = p;
            id<MTLBuffer> scalars = [g_device newBufferWithBytes:jobs[j].scalars
                                                          length:(size_t)p.n * 32
                                                         options:MTLResourceStorageModeShared];
            id<MTLBuffer> out = [g_device newBufferWithLength:(size_t)p.num_windows * kJacBytes
                                                      options:MTLResourceStorageModeShared];
            if (scalars == nil || out == nil) {
                return NULL;
            }
            [batch.outputs addObject:out];
            if (profile) {
                fprintf(stderr, "job n=%u c=%u windows=%u buckets=%u\n", p.n, p.c, p.num_windows, p.nb - 1);
            }

            id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
            [blit fillBuffer:counts range:NSMakeRange(0, (size_t)p.num_windows * p.nb * 4) value:0];
            [blit fillBuffer:bucket_sums range:NSMakeRange(0, (size_t)p.num_windows * p.nb * kXyzzBytes) value:0];
            [blit endEncoding];

            stage("decompose", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kDecompose]];
              [enc setBuffer:scalars offset:0 atIndex:0];
              [enc setBuffer:digits offset:0 atIndex:1];
              [enc setBuffer:counts offset:0 atIndex:2];
              [enc setBytes:&p length:sizeof(p) atIndex:3];
              dispatch_1d(enc, kDecompose, p.n);
            });
            stage("scan", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kScan]];
              [enc setBuffer:counts offset:0 atIndex:0];
              [enc setBuffer:offsets offset:0 atIndex:1];
              [enc setBuffer:cursors offset:0 atIndex:2];
              [enc setBuffer:totals offset:0 atIndex:3];
              [enc setBytes:&p length:sizeof(p) atIndex:4];
              const NSUInteger width = MIN((NSUInteger)256, g_kernels[kScan].maxTotalThreadsPerThreadgroup);
              [enc dispatchThreadgroups:MTLSizeMake(p.num_windows, 1, 1)
                  threadsPerThreadgroup:MTLSizeMake(width, 1, 1)];
            });
            stage("scatter", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kScatter]];
              [enc setBuffer:digits offset:0 atIndex:0];
              [enc setBuffer:cursors offset:0 atIndex:1];
              [enc setBuffer:sorted offset:0 atIndex:2];
              [enc setBytes:&p length:sizeof(p) atIndex:3];
              dispatch_2d(enc, kScatter, p.n, p.num_windows);
            });
            stage("accumulate", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kAccumulate]];
              [enc setBuffer:point_table offset:0 atIndex:0];
              [enc setBuffer:sorted offset:0 atIndex:1];
              [enc setBuffer:offsets offset:0 atIndex:2];
              [enc setBuffer:totals offset:0 atIndex:3];
              [enc setBuffer:bucket_sums offset:0 atIndex:4];
              [enc setBuffer:heads offset:0 atIndex:5];
              [enc setBytes:&p length:sizeof(p) atIndex:6];
              dispatch_2d(enc, kAccumulate, p.num_segs, p.num_windows);
            });
            stage("bucket_finish", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kBucketFinish]];
              [enc setBuffer:counts offset:0 atIndex:0];
              [enc setBuffer:offsets offset:0 atIndex:1];
              [enc setBuffer:bucket_sums offset:0 atIndex:2];
              [enc setBuffer:heads offset:0 atIndex:3];
              [enc setBytes:&p length:sizeof(p) atIndex:4];
              dispatch_2d(enc, kBucketFinish, p.nb, p.num_windows);
            });
            stage("window_groups", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kWindowGroups]];
              [enc setBuffer:bucket_sums offset:0 atIndex:0];
              [enc setBuffer:group_sums offset:0 atIndex:1];
              [enc setBytes:&p length:sizeof(p) atIndex:2];
              dispatch_2d(enc, kWindowGroups, p.groups, p.num_windows);
            });
            stage("window_combine", ^(id<MTLComputeCommandEncoder> enc) {
              [enc setComputePipelineState:g_kernels[kWindowCombine]];
              [enc setBuffer:group_sums offset:0 atIndex:0];
              [enc setBuffer:out offset:0 atIndex:1];
              [enc setBytes:&p length:sizeof(p) atIndex:2];
              [enc dispatchThreadgroups:MTLSizeMake(p.num_windows, 1, 1)
                  threadsPerThreadgroup:MTLSizeMake(combine_threads, 1, 1)];
            });
        }
        batch.commands = cb;
        [batch.commands commit];
        return (__bridge_retained void*)batch;
    }
}

int bb_metal_msm_wait(void* handle, bb_metal_msm_result* results, double* gpu_ms)
{
    if (handle == NULL) {
        return -1;
    }
    BBMetalMsmBatch* batch = (__bridge_transfer BBMetalMsmBatch*)handle;
    [batch.commands waitUntilCompleted];
    if (batch.commands.status != MTLCommandBufferStatusCompleted) {
        fprintf(
            stderr, "bb metal msm: command buffer failed: %s\n", batch.commands.error.localizedDescription.UTF8String);
        return -1;
    }
    if (gpu_ms != NULL) {
        *gpu_ms = (batch.commands.GPUEndTime - batch.commands.GPUStartTime) * 1e3;
    }
    const Params* all_params = (const Params*)batch.params.bytes;
    for (NSUInteger j = 0; j < batch.outputs.count; ++j) {
        results[j].window_bits = all_params[j].c;
        results[j].wide_windows = all_params[j].wide;
        results[j].num_windows = all_params[j].num_windows;
        memcpy(results[j].window_sums, batch.outputs[j].contents, (size_t)all_params[j].num_windows * kJacBytes);
    }
    return 0;
}
