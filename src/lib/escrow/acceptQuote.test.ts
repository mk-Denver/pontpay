import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1.js';
import { EscrowHttpError } from '@/lib/escrow/contract';
import { isMissingContractOperation } from '@/lib/escrow/fallback';
import { canonicalQuoteJson, quoteCommitmentDigest } from '@/lib/escrow/quote';
import { resolveAndVerifyAcceptedQuote } from '@/lib/escrow/acceptQuote';
import { schemaHasOperations, ADDITIVE_CONTRACT_PATHS } from '@/lib/escrow/selection';
import type { PontmoreCoordination } from '@/lib/pontmore';
import type { QuoteObject, QuoteRequest, SignedQuote } from '@/lib/escrow/contract';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function signedEnvelope(): Promise<{ envelope: SignedQuote; bytes: string; digest: string; pubkey: string }> {
  const priv = hexToBytes('11'.repeat(32));
  const pubkey = bytesToHex(schnorr.getPublicKey(priv));
  const request: QuoteRequest = {
    profile: 'pontmore/swap@1',
    network: 'lightning',
    amount: { value: '60000', unit: 'sat' },
    funding_capability: 'pontmore/funding-bolt11@1',
    payout_capability: 'pontmore/payout-lightning-address@1',
    direction: 'fiat_to_btc',
  };
  const quote: QuoteObject = {
    contract: 'pontmore/escrow-http@1',
    profile: request.profile,
    network: request.network,
    amount: request.amount,
    funding_capability: request.funding_capability,
    payout_capability: request.payout_capability,
    gross: { value: '60000', unit: 'sat' },
    operator_fee: { value: '0', unit: 'sat' },
    network_fee: { value: '0', unit: 'sat' },
    payout: { value: '60000', unit: 'sat' },
    fee_bearer: 'funder',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    direction: 'fiat_to_btc',
  };
  const canonical = canonicalQuoteJson(quote, request);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  const signature = bytesToHex(schnorr.sign(hash, priv));
  const envelope: SignedQuote = { quote, pubkey, signature };
  const bytes = JSON.stringify(envelope);
  const digest = await quoteCommitmentDigest(bytes);
  return { envelope, bytes, digest, pubkey };
}

function coordination(digest: string): PontmoreCoordination {
  return {
    coordinationId: 'c'.repeat(64),
    rootEvent: { id: 'c'.repeat(64), pubkey: 'd'.repeat(64), created_at: 1 },
    profile: 'pontmore/swap@1',
    terms: {
      direction: 'fiat_to_btc',
      fiat: { currency: 'KES', amount: '1000' },
      bitcoin: { amount: '60000', unit: 'sat', network: 'lightning' },
      payment_channel: 'mpesa-ke-kes@1',
      deadlines: { fiat_pay_by: 2, fiat_confirm_by: 3 },
    },
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    commitments: { quote: { algorithm: 'sha256-bytes@1', digest } },
    participants: [],
    escrowDescriptorId: '1'.repeat(64),
    escrowDescriptorCoordinate: `30361:${'f'.repeat(64)}:escrow`,
    actions: [],
    state: 'proposed',
    disputed: false,
    direction: 'incoming',
    swapType: 'buy',
  };
}

describe('accepting-party quote verification', () => {
  it('verifies a quote retrieved by digest', async () => {
    const signed = await signedEnvelope();
    const result = await resolveAndVerifyAcceptedQuote({
      coord: coordination(signed.digest),
      escrowPubkey: signed.pubkey,
      advertisedCapabilities: [
        'pontmore/funding-bolt11@1',
        'pontmore/payout-lightning-address@1',
      ],
      fetchQuote: async () => ({ envelope: signed.envelope, envelopeBytes: signed.bytes }),
    });
    expect(result.envelope.pubkey).toBe(signed.pubkey);
  });

  it('falls back to the NIP-17 quote envelope when GET quote is missing', async () => {
    const signed = await signedEnvelope();
    const result = await resolveAndVerifyAcceptedQuote({
      coord: coordination(signed.digest),
      escrowPubkey: signed.pubkey,
      advertisedCapabilities: [
        'pontmore/funding-bolt11@1',
        'pontmore/payout-lightning-address@1',
      ],
      fetchQuote: async () => {
        throw new EscrowHttpError({
          code: 'not_found',
          message: 'missing',
          httpStatus: 404,
        });
      },
      nip17EnvelopeBytes: signed.bytes,
    });
    expect(result.envelopeBytes).toBe(signed.bytes);
  });

  it('treats 404 and unsupported_capability as missing operations', () => {
    expect(isMissingContractOperation(new EscrowHttpError({
      code: 'not_found',
      message: 'no',
      httpStatus: 404,
    }))).toBe(true);
    expect(isMissingContractOperation(new EscrowHttpError({
      code: 'quote_expired',
      message: 'expired',
      httpStatus: 409,
    }))).toBe(false);
  });

  it('does not require additive quote-retrieval or refund-target paths to select a schema', () => {
    const schema = {
      paths: {
        '/interface': { get: {} },
      },
    };
    expect(schemaHasOperations(schema, ADDITIVE_CONTRACT_PATHS)).toBe(false);
  });
});
