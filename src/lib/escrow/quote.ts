/**
 * Quote canonicalization and BIP-340 verification for pontmore/escrow-http@1.
 */

import { schnorr } from '@noble/curves/secp256k1.js';
import {
  ESCROW_HTTP_CONTRACT,
  HEX128_PATTERN,
  HEX64_PATTERN,
  type QuoteObject,
  type QuoteRequest,
  type SatAmount,
  type SignedQuote,
} from '@/lib/escrow/contract';

const QUOTE_KEY_ORDER = [
  'contract',
  'profile',
  'network',
  'amount',
  'funding_capability',
  'payout_capability',
  'gross',
  'operator_fee',
  'network_fee',
  'payout',
  'fee_bearer',
  'expires_at',
  'terms_digest',
  'direction',
] as const;

function canonicalAmount(amount: SatAmount): { value: string; unit: 'sat' } {
  return { value: amount.value, unit: 'sat' };
}

/** Canonical UTF-8 JSON bytes of a quote object (no insignificant whitespace). */
export function canonicalQuoteJson(quote: QuoteObject, request: Pick<QuoteRequest, 'terms_digest' | 'direction'>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of QUOTE_KEY_ORDER) {
    if (key === 'terms_digest') {
      if (request.terms_digest !== undefined) ordered.terms_digest = quote.terms_digest;
      continue;
    }
    if (key === 'direction') {
      if (request.direction !== undefined) ordered.direction = quote.direction;
      continue;
    }
    if (key === 'amount' || key === 'gross' || key === 'operator_fee' || key === 'network_fee' || key === 'payout') {
      ordered[key] = canonicalAmount(quote[key]);
      continue;
    }
    ordered[key] = quote[key];
  }
  return JSON.stringify(ordered);
}

export function canonicalSignedQuoteJson(envelope: SignedQuote): string {
  return JSON.stringify({
    quote: envelope.quote,
    pubkey: envelope.pubkey,
    signature: envelope.signature,
  });
}

async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return new Uint8Array(digest);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function parseSignedQuote(value: unknown): SignedQuote {
  if (!value || typeof value !== 'object') throw new Error('Quote envelope is not an object');
  const obj = value as Record<string, unknown>;
  if (!obj.quote || typeof obj.quote !== 'object') throw new Error('Quote envelope missing quote');
  if (typeof obj.pubkey !== 'string' || !HEX64_PATTERN.test(obj.pubkey)) {
    throw new Error('Quote envelope pubkey is invalid');
  }
  if (typeof obj.signature !== 'string' || !HEX128_PATTERN.test(obj.signature)) {
    throw new Error('Quote envelope signature is invalid');
  }
  return {
    quote: obj.quote as QuoteObject,
    pubkey: obj.pubkey,
    signature: obj.signature,
  };
}

export interface QuoteVerificationInput {
  envelope: SignedQuote;
  request: QuoteRequest;
  escrowPubkey: string;
  now?: number;
}

/** Verify signature, expiry, capability match, and request binding. */
export async function verifySignedQuote(input: QuoteVerificationInput): Promise<void> {
  const { envelope, request, escrowPubkey } = input;
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const quote = envelope.quote;

  if (envelope.pubkey !== escrowPubkey) {
    throw new Error('Quote pubkey does not match escrow_pubkey');
  }
  if (quote.contract !== ESCROW_HTTP_CONTRACT) {
    throw new Error('Quote contract mismatch');
  }
  if (quote.profile !== request.profile) throw new Error('Quote profile mismatch');
  if (quote.network !== request.network) throw new Error('Quote network mismatch');
  if (quote.amount.value !== request.amount.value || quote.amount.unit !== 'sat') {
    throw new Error('Quote amount mismatch');
  }
  if (quote.funding_capability !== request.funding_capability) {
    throw new Error('Quote funding capability mismatch');
  }
  if (quote.payout_capability !== request.payout_capability) {
    throw new Error('Quote payout capability mismatch');
  }
  if (request.terms_digest !== undefined && quote.terms_digest !== request.terms_digest) {
    throw new Error('Quote terms_digest mismatch');
  }
  if (request.direction !== undefined && quote.direction !== request.direction) {
    throw new Error('Quote direction mismatch');
  }
  if (quote.expires_at <= now) throw new Error('Quote has expired');

  const canonical = canonicalQuoteJson(quote, request);
  const digest = await sha256Bytes(new TextEncoder().encode(canonical));
  const ok = schnorr.verify(hexToBytes(envelope.signature), digest, hexToBytes(envelope.pubkey));
  if (!ok) throw new Error('Quote signature is invalid');
}

/** PIP-02 sha256-bytes@1 digest of the exact signed-quote envelope bytes. */
export async function quoteCommitmentDigest(envelopeBytes: string): Promise<string> {
  const digest = await sha256Bytes(new TextEncoder().encode(envelopeBytes));
  const hex = Array.from(digest)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256:${hex}`;
}
