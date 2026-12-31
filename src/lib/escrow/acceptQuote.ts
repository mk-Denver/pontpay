/**
 * Accepting-participant quote verification for pontmore/escrow-http@1.
 *
 * Prefer GET /quotes/{digest}. If the escrow does not implement retrieval yet,
 * fall back to the exact signed-quote envelope bytes sent over NIP-17.
 */

import { HEX64_PATTERN } from '@/lib/escrow/contract';
import { isMissingContractOperation } from '@/lib/escrow/fallback';
import {
  parseSignedQuote,
  quoteCommitmentDigest,
  verifySignedQuote,
} from '@/lib/escrow/quote';
import type { QuoteRequest, SignedQuote } from '@/lib/escrow/contract';
import type { QuoteResult } from '@/lib/escrow/client';
import type { PontmoreCoordination } from '@/lib/pontmore';

export function quoteDigestHex(commitmentDigest: string): string {
  const hex = commitmentDigest.startsWith('sha256:')
    ? commitmentDigest.slice('sha256:'.length)
    : commitmentDigest;
  if (!HEX64_PATTERN.test(hex)) {
    throw new Error('Quote commitment digest is invalid');
  }
  return hex;
}

export function quoteRequestFromCoordination(
  coord: PontmoreCoordination,
  envelope: SignedQuote,
): QuoteRequest {
  return {
    profile: coord.profile,
    network: envelope.quote.network,
    amount: { value: coord.terms.bitcoin.amount, unit: 'sat' },
    funding_capability: envelope.quote.funding_capability,
    payout_capability: envelope.quote.payout_capability,
    direction: coord.terms.direction,
    terms_digest: envelope.quote.terms_digest,
  };
}

export async function resolveAndVerifyAcceptedQuote(opts: {
  coord: PontmoreCoordination;
  escrowPubkey: string;
  advertisedCapabilities: readonly string[];
  fetchQuote?: (digestHex: string) => Promise<QuoteResult>;
  nip17EnvelopeBytes?: string | null;
}): Promise<QuoteResult> {
  const commitment = opts.coord.commitments?.quote;
  if (!commitment?.digest) {
    throw new Error('Coordination root is missing commitments.quote');
  }
  const expectedDigest = commitment.digest.startsWith('sha256:')
    ? commitment.digest
    : `sha256:${commitment.digest}`;
  const digestHex = quoteDigestHex(commitment.digest);

  let result: QuoteResult | null = null;
  if (opts.fetchQuote) {
    try {
      result = await opts.fetchQuote(digestHex);
    } catch (err) {
      if (!isMissingContractOperation(err)) throw err;
    }
  }

  if (!result) {
    if (!opts.nip17EnvelopeBytes) {
      throw new Error('Signed quote is unavailable from the escrow and the private lane');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(opts.nip17EnvelopeBytes);
    } catch {
      throw new Error('NIP-17 quote envelope is not valid JSON');
    }
    result = {
      envelope: parseSignedQuote(parsed),
      envelopeBytes: opts.nip17EnvelopeBytes,
    };
  }

  const actualDigest = await quoteCommitmentDigest(result.envelopeBytes);
  if (actualDigest !== expectedDigest) {
    throw new Error('Quote envelope digest does not match commitments.quote');
  }

  const request = quoteRequestFromCoordination(opts.coord, result.envelope);
  if (
    opts.advertisedCapabilities.length > 0
    && !opts.advertisedCapabilities.includes(request.funding_capability)
  ) {
    throw new Error('Quote funding capability is not advertised by the escrow');
  }
  if (
    opts.advertisedCapabilities.length > 0
    && !opts.advertisedCapabilities.includes(request.payout_capability)
  ) {
    throw new Error('Quote payout capability is not advertised by the escrow');
  }

  await verifySignedQuote({
    envelope: result.envelope,
    request,
    escrowPubkey: opts.escrowPubkey,
  });
  return result;
}

export function nip17QuoteEnvelope(
  messages: Array<{ payload: { type: string; data: string } }> | undefined,
): string | null {
  const match = messages?.find((m) => m.payload.type === 'escrow_quote');
  return match?.payload.data ?? null;
}
