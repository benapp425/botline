/**
 * UI contract entry.
 * Re-export lib/contract.ts once core has landed, and delete this indirection
 * only after every import has moved. Until then the mock is the source.
 */
export * from "./mock/contract";
