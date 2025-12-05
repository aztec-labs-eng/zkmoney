/**
 * Type declarations for react-native-fs
 * This is a minimal declaration to make TypeScript happy.
 * For full API documentation, see https://github.com/itinance/react-native-fs
 */

declare module "react-native-fs" {
  export const LibraryDirectoryPath: string
  export const DocumentDirectoryPath: string
  export const CachesDirectoryPath: string

  export interface StatResult {
    name: string
    path: string
    size: string | number
    mode: number
    mtime: Date
    isFile(): boolean
    isDirectory(): boolean
  }

  export interface ReadDirItem {
    ctime: Date
    mtime: Date
    name: string
    path: string
    size: number
    isFile(): boolean
    isDirectory(): boolean
  }

  export interface DownloadFileOptions {
    fromUrl: string
    toFile: string
    headers?: { [key: string]: string }
    background?: boolean
    discretionary?: boolean
    cacheable?: boolean
    progressInterval?: number
    progressDivider?: number
    begin?: (res: DownloadBeginCallbackResult) => void
    progress?: (res: DownloadProgressCallbackResult) => void
    resumable?: () => void
    connectionTimeout?: number
    readTimeout?: number
    backgroundTimeout?: number
  }

  export interface DownloadBeginCallbackResult {
    jobId: number
    statusCode: number
    contentLength: number
    headers: { [key: string]: string }
  }

  export interface DownloadProgressCallbackResult {
    jobId: number
    contentLength: number
    bytesWritten: number
  }

  export interface DownloadResult {
    jobId: number
    statusCode: number
    bytesWritten: number
  }

  export interface DownloadResultPromise {
    jobId: number
    promise: Promise<DownloadResult>
  }

  export function exists(filepath: string): Promise<boolean>
  export function mkdir(
    filepath: string,
    options?: { NSURLIsExcludedFromBackupKey?: boolean },
  ): Promise<void>
  export function readFile(filepath: string, encoding?: string): Promise<string>
  export function stat(filepath: string): Promise<StatResult>
  export function readDir(dirpath: string): Promise<ReadDirItem[]>
  export function unlink(filepath: string): Promise<void>
  export function downloadFile(options: DownloadFileOptions): DownloadResultPromise
}
