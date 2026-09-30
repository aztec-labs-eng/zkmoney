const MODULE_DOWNLOAD_FAILURE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/

export function isModuleDownloadFailure(e: unknown): boolean {
  return e instanceof TypeError && MODULE_DOWNLOAD_FAILURE.test(e.message)
}
