/**
 * React Native CRS downloader with filesystem caching
 * Adapted from browser/cached_net_crs.ts to use react-native-fs instead of IndexedDB
 */

import RNFS from 'react-native-fs';
import type { BarretenbergApiNative } from '../../barretenberg_api/native.js';

const CRS_URLS = {
  BN254_G1: 'https://crs.aztec.network/g1.dat',
  BN254_G2: 'https://crs.aztec.network/g2.dat',
  // Each bb generation hardcodes its ECCVM VK as MSMs over one grumpkin point set — v5-line bb
  // (5.0.0-nightly.20260701+) over v2, the frozen v4 fork over v1. The wrong set fails the IPA
  // G_0 check, so the loader picks per generation (see grumpkinSrsVersion).
  GRUMPKIN_G1_V1: 'https://crs.aztec.network/grumpkin_g1.dat',
  GRUMPKIN_G1_V2: 'https://crs.aztec.network/grumpkin_g1_v2.dat',
} as const;

type GrumpkinSrsVersion = 'v1' | 'v2';

const grumpkinSrsVersion = (api?: BarretenbergApiNative): GrumpkinSrsVersion =>
  api?.hybridObjectName === 'BBRNV4' ? 'v1' : 'v2';

const GRUMPKIN_BUNDLE_FILES: Record<GrumpkinSrsVersion, string> = {
  v1: 'grumpkin-v1.local',
  v2: 'grumpkin.local',
};

const BYTES_PER_POINT = 64;

export type ProgressCallback = (downloaded: number, total: number, phase: string) => void;

/**
 * Downloader for BN254 CRS from the web with filesystem caching
 * Now with bundle-first loading strategy (eliminates 4.5s network download!)
 */
export class CachedNetCrs {
  private g1Data!: Uint8Array;
  private g2Data!: Uint8Array;
  private cacheDir: string;
  private api?: BarretenbergApiNative;

  constructor(
    public readonly numPoints: number,
    api?: BarretenbergApiNative,
  ) {
    this.cacheDir = `${RNFS.LibraryDirectoryPath}/aztec-crs`;
    this.api = api;
  }

  static async new(numPoints: number, onProgress?: ProgressCallback, api?: BarretenbergApiNative) {
    const crs = new CachedNetCrs(numPoints, api);
    await crs.init(onProgress);
    return crs;
  }

  /**
   * Try to load CRS from bundled .local file (FAST - no network!)
   * Returns true if successful, false if bundle not found
   */
  private async tryLoadFromBundle(): Promise<boolean> {
    if (!this.api) {
      return false;
    }

    // Note: On iOS, RNFS doesn't expose MainBundlePath directly in TypeScript types
    // but it exists at runtime. We cast to any to access it.
    const MainBundlePath = (RNFS as any).MainBundlePath as string | undefined;
    if (!MainBundlePath) {
      // console.log(`[CachedNetCrs] 📦 MainBundlePath not available (non-iOS platform?)`)
      return false;
    }

    const bundlePath = `${MainBundlePath}/bn254.local`;
    const exists = await RNFS.exists(bundlePath);

    if (!exists) {
      // console.log(`[CachedNetCrs] 📦 No bundled CRS found at ${bundlePath}`)
      return false;
    }

    try {
      // console.log(`[CachedNetCrs] 🚀 Loading BN254 SRS from bundle (FAST!)...`)
      const tStart = Date.now();

      // Let native code handle everything (deserialize + init)
      await this.api.srsInitSrs(bundlePath, this.numPoints);

      const tEnd = Date.now();
      // console.log(
      //   `[CachedNetCrs] ✅ Bundle load complete in ${tEnd - tStart}ms (vs ~4500ms network download!)`,
      // )

      // Set dummy data (SRS already initialized in native)
      this.g1Data = new Uint8Array(0);
      this.g2Data = new Uint8Array(0);

      return true;
    } catch (error) {
      console.error(`[CachedNetCrs] ❌ Failed to load from bundle:`, error);
      return false;
    }
  }

  /**
   * Initialize CRS - try bundle first, fallback to cache/download
   */
  async init(onProgress?: ProgressCallback) {
    const tInitStart = Date.now();

    // FAST PATH: Try bundled CRS first (eliminates 4.5s download!)
    const loadedFromBundle = await this.tryLoadFromBundle();
    if (loadedFromBundle) {
      const tInitEnd = Date.now();
      // console.log(`[Perf][CRS][RN] BN254 init (BUNDLE): ${tInitEnd - tInitStart}ms 🚀`)
      return;
    }

    // SLOW PATH: Fallback to network download with filesystem caching
    console.log(`[CachedNetCrs] 📥 Falling back to network download...`);
    const tEnsureStart = Date.now();
    await this.ensureCacheDir();
    const tEnsureEnd = Date.now();

    const g1Path = `${this.cacheDir}/bn254_g1_${this.numPoints}.dat`;
    const g2Path = `${this.cacheDir}/bn254_g2.dat`;

    const g1DataLength = this.numPoints * BYTES_PER_POINT;

    // Check and load/download G1
    const tG1Start = Date.now();
    const g1Exists = await RNFS.exists(g1Path);
    if (g1Exists) {
      const tStatStart = Date.now();
      const stat = await RNFS.stat(g1Path);
      const tStatEnd = Date.now();
      if (Number(stat.size) === g1DataLength) {
        // console.log(`[CachedNetCrs] Loading BN254 G1 from cache (${this.numPoints} points)`)
        const tLoadStart = Date.now();
        this.g1Data = await this.loadFromFile(g1Path);
        const tLoadEnd = Date.now();
        // console.log(
        //   `[Perf][CRS][RN] BN254 G1 cache: stat=${tStatEnd - tStatStart}ms load=${tLoadEnd - tLoadStart}ms`,
        // )
      } else {
        // console.log(`[CachedNetCrs] Cached BN254 G1 size mismatch, re-downloading...`)
        const tDlStart = Date.now();
        this.g1Data = await this.downloadG1Data(g1Path, onProgress);
        const tDlEnd = Date.now();
        // console.log(`[Perf][CRS][RN] BN254 G1 re-download ms=${tDlEnd - tDlStart}`)
      }
    } else {
      // console.log(`[CachedNetCrs] Downloading BN254 G1 (${this.numPoints} points)...`)
      const tDlStart = Date.now();
      this.g1Data = await this.downloadG1Data(g1Path, onProgress);
      const tDlEnd = Date.now();
      // console.log(`[Perf][CRS][RN] BN254 G1 download ms=${tDlEnd - tDlStart}`)
    }
    const tG1End = Date.now();

    // Check and load/download G2
    const tG2Start = Date.now();
    const g2Exists = await RNFS.exists(g2Path);
    if (g2Exists) {
      // console.log(`[CachedNetCrs] Loading BN254 G2 from cache`)
      const tLoadStart = Date.now();
      this.g2Data = await this.loadFromFile(g2Path);
      const tLoadEnd = Date.now();
      // console.log(`[Perf][CRS][RN] BN254 G2 cache load ms=${tLoadEnd - tLoadStart}`)
    } else {
      // console.log(`[CachedNetCrs] Downloading BN254 G2...`)
      const tDlStart = Date.now();
      this.g2Data = await this.downloadG2Data(g2Path, onProgress);
      const tDlEnd = Date.now();
      // console.log(`[Perf][CRS][RN] BN254 G2 download ms=${tDlEnd - tDlStart}`)
    }
    const tG2End = Date.now();

    // console.log(`[CachedNetCrs] ✅ Initialization complete`)
    const tInitEnd = Date.now();
    // console.log(
    //   `[Perf][CRS][RN] BN254 init breakdown: ensureDir=${tEnsureEnd - tEnsureStart}ms G1=${tG1End - tG1Start}ms G2=${tG2End - tG2Start}ms TOTAL=${tInitEnd - tInitStart}ms`,
    // )
  }

  /**
   * Download G1 data with byte range
   */
  private async downloadG1Data(destPath: string, onProgress?: ProgressCallback): Promise<Uint8Array> {
    const g1End = this.numPoints * BYTES_PER_POINT - 1;
    const totalBytes = g1End + 1;

    const downloadOptions = {
      fromUrl: CRS_URLS.BN254_G1,
      toFile: destPath,
      headers: {
        Range: `bytes=0-${g1End}`,
      },
      progressDivider: 10,
      progress: (res: any) => {
        onProgress?.(res.bytesWritten, totalBytes, 'BN254 G1');
      },
    };

    const result = await RNFS.downloadFile(downloadOptions).promise;

    if (result.statusCode !== 206 && result.statusCode !== 200) {
      throw new Error(`Download failed with status ${result.statusCode}`);
    }

    return await this.loadFromFile(destPath);
  }

  /**
   * Download full G2 data (small file)
   */
  private async downloadG2Data(destPath: string, onProgress?: ProgressCallback): Promise<Uint8Array> {
    const downloadOptions = {
      fromUrl: CRS_URLS.BN254_G2,
      toFile: destPath,
      progressDivider: 10,
      progress: (res: any) => {
        onProgress?.(res.bytesWritten, 128, 'BN254 G2');
      },
    };

    const result = await RNFS.downloadFile(downloadOptions).promise;

    if (result.statusCode !== 200) {
      throw new Error(`Download failed with status ${result.statusCode}`);
    }

    return await this.loadFromFile(destPath);
  }

  /**
   * Load binary data from file
   */
  private async loadFromFile(filePath: string): Promise<Uint8Array> {
    const tReadStart = Date.now();
    const base64 = await RNFS.readFile(filePath, 'base64');
    const tReadEnd = Date.now();
    const tConvStart = Date.now();
    const out = this.base64ToUint8Array(base64);
    const tConvEnd = Date.now();
    // console.log(
    //   `[Perf][CRS][RN] loadFromFile ${filePath.split("/").pop()}: read=${tReadEnd - tReadStart}ms b64->u8=${tConvEnd - tConvStart}ms size=${out.length}`,
    // )
    return out;
  }

  /**
   * Convert base64 to Uint8Array
   */
  private base64ToUint8Array(base64: string): Uint8Array {
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  }

  /**
   * Ensure cache directory exists
   */
  private async ensureCacheDir(): Promise<void> {
    const exists = await RNFS.exists(this.cacheDir);
    if (!exists) {
      await RNFS.mkdir(this.cacheDir);
    }
  }

  /**
   * G1 points data for prover key
   */
  getG1Data(): Uint8Array {
    return this.g1Data;
  }

  /**
   * G2 points data for verification key
   */
  getG2Data(): Uint8Array {
    return this.g2Data;
  }
}

/**
 * Downloader for Grumpkin CRS from the web with filesystem caching
 * Now with bundle-first loading strategy (eliminates network download!)
 */
export class CachedNetGrumpkinCrs {
  private g1Data!: Uint8Array;
  private cacheDir: string;
  private api?: BarretenbergApiNative;

  constructor(
    public readonly numPoints: number,
    api?: BarretenbergApiNative,
  ) {
    this.cacheDir = `${RNFS.LibraryDirectoryPath}/aztec-crs`;
    this.api = api;
  }

  static async new(numPoints: number, onProgress?: ProgressCallback, api?: BarretenbergApiNative) {
    const crs = new CachedNetGrumpkinCrs(numPoints, api);
    await crs.init(onProgress);
    return crs;
  }

  /**
   * Try to load CRS from bundled .local file (FAST - no network!)
   * Returns true if successful, false if bundle not found
   */
  private async tryLoadFromBundle(): Promise<boolean> {
    if (!this.api) {
      return false;
    }

    // Note: On iOS, RNFS doesn't expose MainBundlePath directly in TypeScript types
    // but it exists at runtime. We cast to any to access it.
    const MainBundlePath = (RNFS as any).MainBundlePath as string | undefined;
    if (!MainBundlePath) {
      // console.log(`[CachedNetGrumpkinCrs] 📦 MainBundlePath not available (non-iOS platform?)`);
      return false;
    }

    const bundlePath = `${MainBundlePath}/${GRUMPKIN_BUNDLE_FILES[grumpkinSrsVersion(this.api)]}`;
    const exists = await RNFS.exists(bundlePath);

    if (!exists) {
      console.log(`[CachedNetGrumpkinCrs] 📦 No bundled CRS found at ${bundlePath}`);
      return false;
    }

    try {
      // console.log(`[CachedNetGrumpkinCrs] 🚀 Loading Grumpkin SRS from bundle (FAST!)...`);
      const tStart = Date.now();

      // Let native code handle everything (deserialize + init)
      await this.api.srsInitGrumpkinSrs(bundlePath, this.numPoints);

      const tEnd = Date.now();
      // console.log(
      //   `[CachedNetGrumpkinCrs] ✅ Bundle load complete in ${tEnd - tStart}ms (vs ~300ms network download)`,
      // )

      // Set dummy data (SRS already initialized in native)
      this.g1Data = new Uint8Array(0);

      return true;
    } catch (error) {
      console.error(`[CachedNetGrumpkinCrs] ❌ Failed to load from bundle:`, error);
      return false;
    }
  }

  /**
   * Initialize CRS - try bundle first, fallback to cache/download
   */
  async init(onProgress?: ProgressCallback) {
    const tInitStart = Date.now();

    // FAST PATH: Try bundled CRS first (eliminates network download!)
    const loadedFromBundle = await this.tryLoadFromBundle();
    if (loadedFromBundle) {
      const tInitEnd = Date.now();
      // console.log(`[Perf][CRS][RN] Grumpkin init (BUNDLE): ${tInitEnd - tInitStart}ms 🚀`)
      return;
    }

    // SLOW PATH: Fallback to network download with filesystem caching
    console.log(`[CachedNetGrumpkinCrs] 📥 Falling back to network download...`);
    const tEnsureStart = Date.now();
    await this.ensureCacheDir();
    const tEnsureEnd = Date.now();

    // Version in the filename keeps the v1/v2 caches apart (size-only check below can't tell them apart).
    const g1Path = `${this.cacheDir}/grumpkin_g1_${grumpkinSrsVersion(this.api)}_${this.numPoints}.dat`;
    const g1DataLength = this.numPoints * BYTES_PER_POINT;

    // Check and load/download G1
    const tG1Start = Date.now();
    const g1Exists = await RNFS.exists(g1Path);
    if (g1Exists) {
      const tStatStart = Date.now();
      const stat = await RNFS.stat(g1Path);
      const tStatEnd = Date.now();
      if (Number(stat.size) === g1DataLength) {
        console.log(`[CachedNetGrumpkinCrs] Loading Grumpkin G1 from cache (${this.numPoints} points)`);
        const tLoadStart = Date.now();
        this.g1Data = await this.loadFromFile(g1Path);
        const tLoadEnd = Date.now();
        // console.log(
        //   `[Perf][CRS][RN] Grumpkin G1 cache: stat=${tStatEnd - tStatStart}ms load=${tLoadEnd - tLoadStart}ms`,
        // )
      } else {
        console.log(`[CachedNetGrumpkinCrs] Cached Grumpkin G1 size mismatch, re-downloading...`);
        const tDlStart = Date.now();
        this.g1Data = await this.downloadG1Data(g1Path, onProgress);
        const tDlEnd = Date.now();
        // console.log(`[Perf][CRS][RN] Grumpkin G1 re-download ms=${tDlEnd - tDlStart}`)
      }
    } else {
      console.log(`[CachedNetGrumpkinCrs] Downloading Grumpkin G1 (${this.numPoints} points)...`);
      const tDlStart = Date.now();
      this.g1Data = await this.downloadG1Data(g1Path, onProgress);
      const tDlEnd = Date.now();
      // console.log(`[Perf][CRS][RN] Grumpkin G1 download ms=${tDlEnd - tDlStart}`)
    }
    const tG1End = Date.now();

    console.log(`[CachedNetGrumpkinCrs] ✅ Initialization complete`);
    const tInitEnd = Date.now();
    // console.log(
    //   `[Perf][CRS][RN] Grumpkin init breakdown: ensureDir=${tEnsureEnd - tEnsureStart}ms G1=${tG1End - tG1Start}ms TOTAL=${tInitEnd - tInitStart}ms`,
    // )
  }

  /**
   * Download G1 data with byte range
   */
  private async downloadG1Data(destPath: string, onProgress?: ProgressCallback): Promise<Uint8Array> {
    const g1End = this.numPoints * BYTES_PER_POINT - 1;
    const totalBytes = g1End + 1;

    const downloadOptions = {
      fromUrl: grumpkinSrsVersion(this.api) === 'v1' ? CRS_URLS.GRUMPKIN_G1_V1 : CRS_URLS.GRUMPKIN_G1_V2,
      toFile: destPath,
      headers: {
        Range: `bytes=0-${g1End}`,
      },
      progressDivider: 10,
      progress: (res: any) => {
        onProgress?.(res.bytesWritten, totalBytes, 'Grumpkin G1');
      },
    };

    const result = await RNFS.downloadFile(downloadOptions).promise;

    if (result.statusCode !== 206 && result.statusCode !== 200) {
      throw new Error(`Download failed with status ${result.statusCode}`);
    }

    return await this.loadFromFile(destPath);
  }

  /**
   * Load binary data from file
   */
  private async loadFromFile(filePath: string): Promise<Uint8Array> {
    const base64 = await RNFS.readFile(filePath, 'base64');
    return this.base64ToUint8Array(base64);
  }

  /**
   * Convert base64 to Uint8Array
   */
  private base64ToUint8Array(base64: string): Uint8Array {
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  }

  /**
   * Ensure cache directory exists
   */
  private async ensureCacheDir(): Promise<void> {
    const exists = await RNFS.exists(this.cacheDir);
    if (!exists) {
      await RNFS.mkdir(this.cacheDir);
    }
  }

  /**
   * G1 points data for prover key
   */
  getG1Data(): Uint8Array {
    return this.g1Data;
  }
}
