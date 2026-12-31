/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** JSON array of signed kind-30361 escrow descriptor events used as configured escrows. */
  readonly VITE_ESCROW_DESCRIPTOR_EVENTS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
