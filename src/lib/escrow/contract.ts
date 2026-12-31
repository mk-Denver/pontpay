/**
 * pontmore/escrow-http@1 — shared types, capability identifiers, and error codes.
 *
 * Spec: profiles/escrow-http-v1.md
 */

import type { NostrEvent } from '@nostrify/nostrify';

export const ESCROW_HTTP_CONTRACT = 'pontmore/escrow-http@1' as const;
export const QUOTE_CAPABILITY = 'pontmore/quote@1' as const;

export const FUNDING_BOLT11 = 'pontmore/funding-bolt11@1' as const;
export const FUNDING_CASHU_P2PK = 'pontmore/funding-cashu-p2pk@1' as const;

export const PAYOUT_LIGHTNING_ADDRESS = 'pontmore/payout-lightning-address@1' as const;
export const PAYOUT_BOLT11 = 'pontmore/payout-bolt11@1' as const;
export const PAYOUT_CASHU_P2PK = 'pontmore/payout-cashu-p2pk@1' as const;

export const OPTIONAL_COORDINATION_RELAY = 'pontmore/coordination-relay@1' as const;
export const OPTIONAL_MULTI_FUNDER = 'pontmore/multi-funder@1' as const;
export const OPTIONAL_RELEASE_DECISION = 'pontmore/release-decision@1' as const;
export const OPTIONAL_FUNDING_HOLD_INVOICE = 'pontmore/funding-hold-invoice@1' as const;

export const FUNDING_CAPABILITIES = [FUNDING_BOLT11, FUNDING_CASHU_P2PK] as const;
export const PAYOUT_CAPABILITIES = [
  PAYOUT_LIGHTNING_ADDRESS,
  PAYOUT_BOLT11,
  PAYOUT_CASHU_P2PK,
] as const;

/** Capabilities this client understands and can complete. */
export const CLIENT_SUPPORTED_CAPABILITIES: readonly string[] = [
  ESCROW_HTTP_CONTRACT,
  QUOTE_CAPABILITY,
  FUNDING_BOLT11,
  FUNDING_CASHU_P2PK,
  PAYOUT_LIGHTNING_ADDRESS,
  PAYOUT_BOLT11,
  PAYOUT_CASHU_P2PK,
  OPTIONAL_COORDINATION_RELAY,
  OPTIONAL_MULTI_FUNDER,
];

export const CAPABILITY_ID_PATTERN = /^[a-z0-9]+\/[a-z0-9-]+@[1-9][0-9]*$/;
export const HEX64_PATTERN = /^[0-9a-f]{64}$/;
export const HEX128_PATTERN = /^[0-9a-f]{128}$/;
/** Cashu P2PK keys: 64-hex x-only or 66-hex compressed (02/03). */
export const CASHU_P2PK_PUBKEY_PATTERN = /^(?:[0-9a-f]{64}|0[23][0-9a-f]{64})$/;

export function isCashuP2pkPubkey(value: string): boolean {
  return CASHU_P2PK_PUBKEY_PATTERN.test(value);
}

export const ESCROW_ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'idempotency_conflict',
  'quote_expired',
  'descriptor_unselectable',
  'invalid_request',
  'unsupported_capability',
  'funding_invalid',
  'rate_limited',
  'unavailable',
  'internal',
] as const;

export type EscrowErrorCode = (typeof ESCROW_ERROR_CODES)[number];

export interface SatAmount {
  value: string;
  unit: 'sat';
}

export interface EscrowHttpErrorBody {
  code: EscrowErrorCode;
  message: string;
  coordination_id: string | null;
  retryable: boolean;
}

export class EscrowHttpError extends Error {
  readonly code: EscrowErrorCode | 'unknown';
  readonly coordinationId: string | null;
  readonly retryable: boolean;
  readonly httpStatus: number;

  constructor(opts: {
    code: EscrowErrorCode | 'unknown';
    message: string;
    coordinationId?: string | null;
    retryable?: boolean;
    httpStatus: number;
  }) {
    super(opts.message);
    this.name = 'EscrowHttpError';
    this.code = opts.code;
    this.coordinationId = opts.coordinationId ?? null;
    this.retryable = opts.retryable ?? false;
    this.httpStatus = opts.httpStatus;
  }
}

export interface InterfaceDocument {
  contract: typeof ESCROW_HTTP_CONTRACT;
  base_url: string;
  auth: 'nip98';
  escrow_pubkey: string;
  networks: string[];
  required_capabilities: string[];
  optional_capabilities: string[];
}

export interface QuoteRequest {
  profile: string;
  network: string;
  amount: SatAmount;
  funding_capability: string;
  payout_capability: string;
  terms_digest?: string;
  direction?: 'fiat_to_btc' | 'btc_to_fiat';
}

export interface QuoteObject {
  contract: typeof ESCROW_HTTP_CONTRACT;
  profile: string;
  network: string;
  amount: SatAmount;
  funding_capability: string;
  payout_capability: string;
  gross: SatAmount;
  operator_fee: SatAmount;
  network_fee: SatAmount;
  payout: SatAmount;
  fee_bearer: 'funder' | 'recipient';
  expires_at: number;
  terms_digest?: string;
  direction?: 'fiat_to_btc' | 'btc_to_fiat';
}

export interface SignedQuote {
  quote: QuoteObject;
  pubkey: string;
  signature: string;
}

export interface CoordinationStatus {
  coordination_id: string;
  profile: string;
  state: string;
  funding: 'unfunded' | 'pending' | 'partial' | 'secured';
  payout_set: boolean;
  terminal: boolean;
  forked: boolean;
  escrow_pubkey: string;
}

export interface Bolt11FundingInstruction {
  invoice: string;
  payment_hash?: string;
}

export interface CashuP2pkFundingInstruction {
  mint_url: string;
  operator_pubkey: string;
  refund_pubkey: string;
  locktime: number;
}

export interface FundingInstructions {
  coordination_id: string;
  capability: string;
  expires_at: number;
  amount: SatAmount;
  instruction: Record<string, unknown>;
}

export interface FundingSubmission {
  capability: string;
  material: Record<string, unknown>;
}

export interface PayoutTargetRequest {
  capability: string;
  target: Record<string, unknown>;
}

/** Same capability-typed envelope as payout; sets the refund destination. */
export type RefundTargetRequest = PayoutTargetRequest;

export interface RecoveryResponse {
  coordination_id: string;
  kind: 'authorized_refund' | 'expiry_recovery';
  status: 'pending' | 'available' | 'delivered';
  capability?: string;
  material?: Record<string, unknown>;
}

export interface BindRequest {
  root: NostrEvent;
  descriptor_event: NostrEvent;
}

export type FundingCapability = (typeof FUNDING_CAPABILITIES)[number];
export type PayoutCapability = (typeof PAYOUT_CAPABILITIES)[number];

export function isFundingCapability(value: string): value is FundingCapability {
  return (FUNDING_CAPABILITIES as readonly string[]).includes(value);
}

export function isPayoutCapability(value: string): value is PayoutCapability {
  return (PAYOUT_CAPABILITIES as readonly string[]).includes(value);
}

export function isEscrowErrorCode(value: unknown): value is EscrowErrorCode {
  return typeof value === 'string' && (ESCROW_ERROR_CODES as readonly string[]).includes(value);
}

export function satAmount(value: string | number): SatAmount {
  const normalized = typeof value === 'number' ? String(Math.trunc(value)) : value;
  return { value: normalized, unit: 'sat' };
}
