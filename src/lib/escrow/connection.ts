import type { NostrEvent } from '@nostrify/nostrify';
import type { EscrowSelectionKind } from '@/lib/escrow/selection';

export const ESCROW_CONNECTION_KEY = 'pontpay-escrow-connection';

/** Persisted escrow selection. Older records omit the contract fields. */
export interface EscrowConnection {
  pubkey: string;
  d: string;
  escrowType: string;
  endpoint: string;
  schemaType: string;
  schemaUrl: string;
  connectedAt: number;
  mode?: EscrowSelectionKind;
  contract?: string;
  escrowPubkey?: string;
  requiredCapabilities?: string[];
  optionalCapabilities?: string[];
  networks?: string[];
  descriptorEvent?: NostrEvent;
}

/** Restore a stored selection from before the escrow-http@1 change. */
export function normalizeStoredConnection(value: unknown): EscrowConnection | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.pubkey !== 'string' || typeof raw.endpoint !== 'string') return null;

  const mode: EscrowSelectionKind =
    raw.mode === 'legacy' || raw.mode === 'contract'
      ? raw.mode
      : typeof raw.contract === 'string' && raw.contract
        ? 'contract'
        : 'legacy';

  return {
    pubkey: raw.pubkey,
    d: typeof raw.d === 'string' ? raw.d : 'escrow',
    escrowType: typeof raw.escrowType === 'string' ? raw.escrowType : '',
    endpoint: raw.endpoint,
    schemaType: typeof raw.schemaType === 'string' ? raw.schemaType : 'openapi',
    schemaUrl: typeof raw.schemaUrl === 'string' ? raw.schemaUrl : '',
    connectedAt: typeof raw.connectedAt === 'number' ? raw.connectedAt : 0,
    mode,
    contract: typeof raw.contract === 'string' ? raw.contract : mode === 'contract' ? 'pontmore/escrow-http@1' : '',
    escrowPubkey: typeof raw.escrowPubkey === 'string' ? raw.escrowPubkey : raw.pubkey,
    requiredCapabilities: Array.isArray(raw.requiredCapabilities)
      ? raw.requiredCapabilities.filter((v): v is string => typeof v === 'string')
      : [],
    optionalCapabilities: Array.isArray(raw.optionalCapabilities)
      ? raw.optionalCapabilities.filter((v): v is string => typeof v === 'string')
      : [],
    networks: Array.isArray(raw.networks)
      ? raw.networks.filter((v): v is string => typeof v === 'string')
      : [],
    descriptorEvent: raw.descriptorEvent && typeof raw.descriptorEvent === 'object'
      ? raw.descriptorEvent as NostrEvent
      : undefined,
  };
}

export function isLegacyConnection(connection: EscrowConnection | null | undefined): boolean {
  return !!connection && (connection.mode === 'legacy' || !connection.contract);
}
