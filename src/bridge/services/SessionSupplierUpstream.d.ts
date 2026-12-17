declare module '*/ai-bridge/config/supplier-revision.js' {
  export function managedSupplierRevision(id: string, provider: Record<string, unknown>): string;
  export function nativeSupplierRevision(provider: 'claude' | 'codex', id: string, directory: string): string;
}
