import { describe, expect, it, vi } from 'vitest';
import { EscrowHttpClient } from '@/lib/escrow/client';
import { EscrowHttpError } from '@/lib/escrow/contract';
import type { NostrEvent } from '@nostrify/nostrify';

const BASE = 'https://escrow-a.example/pontmore/escrow-http/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const signer = {
  signEvent: async (template: { kind: number; content: string; tags: string[][]; created_at: number }): Promise<NostrEvent> => ({
    id: 'c'.repeat(64),
    pubkey: 'd'.repeat(64),
    sig: 'e'.repeat(128),
    ...template,
  }),
};

describe('EscrowHttpClient', () => {
  it('calls baseline operations against the descriptor base_url', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === `${BASE}/interface`) {
        return jsonResponse({
          contract: 'pontmore/escrow-http@1',
          base_url: BASE,
          auth: 'nip98',
          escrow_pubkey: '3'.repeat(64),
          networks: ['lightning'],
          required_capabilities: [
            'pontmore/escrow-http@1',
            'pontmore/quote@1',
            'pontmore/funding-bolt11@1',
            'pontmore/payout-lightning-address@1',
          ],
          optional_capabilities: [],
        });
      }
      if (url === `${BASE}/quotes` && method === 'POST') {
        expect(init?.headers).toMatchObject({ Authorization: expect.stringMatching(/^Nostr /) });
        return jsonResponse({
          quote: {
            contract: 'pontmore/escrow-http@1',
            profile: 'pontmore/swap@1',
            network: 'lightning',
            amount: { value: '60000', unit: 'sat' },
            funding_capability: 'pontmore/funding-bolt11@1',
            payout_capability: 'pontmore/payout-lightning-address@1',
            gross: { value: '60000', unit: 'sat' },
            operator_fee: { value: '0', unit: 'sat' },
            network_fee: { value: '0', unit: 'sat' },
            payout: { value: '60000', unit: 'sat' },
            fee_bearer: 'funder',
            expires_at: 1780000000,
            direction: 'fiat_to_btc',
          },
          pubkey: '3'.repeat(64),
          signature: 'a'.repeat(128),
        });
      }
      if (url === `${BASE}/quotes/${'f'.repeat(64)}` && method === 'GET') {
        expect(init?.headers).toMatchObject({ Authorization: expect.stringMatching(/^Nostr /) });
        return jsonResponse({
          quote: {
            contract: 'pontmore/escrow-http@1',
            profile: 'pontmore/swap@1',
            network: 'lightning',
            amount: { value: '60000', unit: 'sat' },
            funding_capability: 'pontmore/funding-bolt11@1',
            payout_capability: 'pontmore/payout-lightning-address@1',
            gross: { value: '60000', unit: 'sat' },
            operator_fee: { value: '0', unit: 'sat' },
            network_fee: { value: '0', unit: 'sat' },
            payout: { value: '60000', unit: 'sat' },
            fee_bearer: 'funder',
            expires_at: 1780000000,
            direction: 'fiat_to_btc',
          },
          pubkey: '3'.repeat(64),
          signature: 'a'.repeat(128),
        });
      }
      if (url === `${BASE}/coordinations/${'c'.repeat(64)}/payout` && method === 'PUT') {
        return new Response(null, { status: 204 });
      }
      if (url === `${BASE}/coordinations/${'c'.repeat(64)}/refund-target` && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { capability: string };
        expect(body.capability).toBe('pontmore/payout-lightning-address@1');
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${method} ${url}`);
    }) as unknown as typeof fetch;

    const client = new EscrowHttpClient({ baseUrl: BASE, signer, fetchImpl });
    const live = await client.getInterface();
    expect(live.escrow_pubkey).toBe('3'.repeat(64));

    const quote = await client.createQuote({
      profile: 'pontmore/swap@1',
      network: 'lightning',
      amount: { value: '60000', unit: 'sat' },
      funding_capability: 'pontmore/funding-bolt11@1',
      payout_capability: 'pontmore/payout-lightning-address@1',
      direction: 'fiat_to_btc',
    });
    expect(quote.envelope.pubkey).toBe('3'.repeat(64));

    const retrieved = await client.getQuote(`sha256:${'f'.repeat(64)}`);
    expect(retrieved.envelope.pubkey).toBe('3'.repeat(64));

    await client.putRefundTarget('c'.repeat(64), {
      capability: 'pontmore/payout-lightning-address@1',
      target: { address: 'refund@example.com' },
    });

    await client.putPayout('c'.repeat(64), {
      capability: 'pontmore/payout-lightning-address@1',
      target: { address: 'recipient@example.com' },
    });
  });

  it('branches on contract error codes', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      code: 'unsupported_capability',
      message: 'funding capability is not advertised',
      coordination_id: null,
      retryable: false,
    }, 422)) as unknown as typeof fetch;

    const client = new EscrowHttpClient({ baseUrl: BASE, signer, fetchImpl });
    await expect(client.createQuote({
      profile: 'pontmore/swap@1',
      network: 'lightning',
      amount: { value: '1', unit: 'sat' },
      funding_capability: 'pontmore/funding-bolt11@1',
      payout_capability: 'pontmore/payout-lightning-address@1',
    })).rejects.toMatchObject({
      code: 'unsupported_capability',
      retryable: false,
    } satisfies Partial<EscrowHttpError>);
  });
});
