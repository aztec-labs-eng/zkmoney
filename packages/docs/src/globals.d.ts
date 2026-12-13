/** The search plugin's own lookup, which its search bar and search page call. It ships no types. */
declare module "@easyops-cn/docusaurus-search-local/dist/client/client/theme/searchByWorker" {
  export function searchByWorker(
    baseUrl: string,
    searchContext: string,
    input: string,
    limit: number,
  ): Promise<unknown[]>
}
