import { requireNativeModule } from "expo"

interface XmtpNativeArchiveModule {
  createArchive(
    installationId: string,
    path: string,
    encryptionKey: number[],
    startNs?: number,
    endNs?: number,
    archiveElements?: string[],
  ): Promise<void>
}

let nativeModule: XmtpNativeArchiveModule | null = null

function requireNativeXmtp(): XmtpNativeArchiveModule {
  if (nativeModule) return nativeModule
  const mod = requireNativeModule<XmtpNativeArchiveModule>("XMTP")
  nativeModule = mod
  return mod
}

/**
 * Calls the iOS XMTP archive bridge directly because @xmtp/react-native-sdk
 * 5.7.0 forwards an extra createArchive argument that this native build does
 * not declare.
 */
export function createXmtpArchiveNative(
  installationId: string,
  path: string,
  encryptionKey: Uint8Array,
  archiveElements: string[] = ["messages", "consent"],
): Promise<void> {
  return requireNativeXmtp().createArchive(
    installationId,
    path,
    Array.from(encryptionKey),
    undefined,
    undefined,
    archiveElements,
  )
}
