import { describe, expect, it } from 'vitest';
import { normalizeStoredConnection, isLegacyConnection } from '@/lib/escrow/connection';
import { assertSafeBaseUrl, assertSafeServiceUrl } from '@/lib/escrow/fetchSafety';
import { isCashuP2pkPubkey } from '@/lib/escrow/contract';
import { buildCoordinationFromEvents } from '@/lib/pontmore';

describe('backward compatible escrow state', () => {
  it('loads a stored selection saved before escrow-http@1', () => {
    const restored = normalizeStoredConnection({
      pubkey: 'a'.repeat(64),
      d: 'escrow',
      escrowType: 'custodial_escrow',
      endpoint: 'https://legacy.example/escrow',
      schemaType: 'openapi',
      schemaUrl: 'https://legacy.example/escrow/openapi.json',
      connectedAt: 1,
    });
    expect(restored).not.toBeNull();
    expect(isLegacyConnection(restored)).toBe(true);
    expect(restored?.endpoint).toBe('https://legacy.example/escrow');
  });

  it('loads a contract selection saved by the earlier revision of this branch', () => {
    const restored = normalizeStoredConnection({
      pubkey: 'a'.repeat(64),
      d: 'escrow',
      escrowType: 'custodial_escrow',
      endpoint: 'https://escrow-a.example/pontmore/escrow-http/v1',
      schemaType: 'openapi',
      schemaUrl: 'https://escrow-a.example/pontmore/escrow-http/v1/openapi.json',
      connectedAt: 1,
      mode: 'contract',
      contract: 'pontmore/escrow-http@1',
      escrowPubkey: '3'.repeat(64),
      requiredCapabilities: [
        'pontmore/escrow-http@1',
        'pontmore/quote@1',
        'pontmore/funding-bolt11@1',
        'pontmore/payout-lightning-address@1',
      ],
      optionalCapabilities: [],
      networks: ['lightning'],
    });
    expect(restored).not.toBeNull();
    expect(isLegacyConnection(restored)).toBe(false);
    expect(restored?.endpoint).toBe('https://escrow-a.example/pontmore/escrow-http/v1');
    expect(restored?.requiredCapabilities).toContain('pontmore/funding-bolt11@1');
  });

  it('loads a coordination root created before quote commitments', () => {
    const root = {
      id: 'c'.repeat(64),
      pubkey: 'd'.repeat(64),
      created_at: 1_700_000_000,
      content: JSON.stringify({
        version: 2,
        profile: 'pontmore/swap@1',
        terms: {
          direction: 'fiat_to_btc',
          fiat: { currency: 'KES', amount: '1000' },
          bitcoin: { amount: '60000', unit: 'sat', network: 'lightning' },
          payment_channel: 'mpesa-ke-kes@1',
          deadlines: { fiat_pay_by: 1_700_100_000, fiat_confirm_by: 1_700_200_000 },
        },
        expires_at: Math.floor(Date.now() / 1000) + 86_400,
      }),
      tags: [
        ['p', 'd'.repeat(64), '', 'swap/customer'],
        ['p', 'e'.repeat(64), '', 'swap/agent'],
        ['p', 'f'.repeat(64), '', 'core/escrow'],
        ['e', '1'.repeat(64), '', 'escrow-version'],
        ['a', `30361:${'f'.repeat(64)}:escrow`, '', 'escrow'],
      ],
    };
    const coord = buildCoordinationFromEvents(root, [], 'd'.repeat(64));
    expect(coord).not.toBeNull();
    expect(coord?.coordinationId).toBe(root.id);
    expect(coord?.commitments).toBeUndefined();
    expect(coord?.state).toBe('proposed');
  });
});

describe('development loopback URLs and Cashu keys', () => {
  it('accepts loopback http base URLs in development', () => {
    expect(assertSafeBaseUrl('http://localhost:3000/pontmore/escrow-http/v1')).toContain('localhost');
    expect(assertSafeServiceUrl('http://127.0.0.1:8787', 'cashu escrow').hostname).toBe('127.0.0.1');
  });

  it('rejects non-loopback http URLs', () => {
    expect(() => assertSafeBaseUrl('http://escrow.example/pontmore/escrow-http/v1')).toThrow(/https/);
  });

  it('accepts x-only and compressed Cashu P2PK keys', () => {
    expect(isCashuP2pkPubkey('a'.repeat(64))).toBe(true);
    expect(isCashuP2pkPubkey(`02${'b'.repeat(64)}`)).toBe(true);
    expect(isCashuP2pkPubkey(`03${'c'.repeat(64)}`)).toBe(true);
    expect(isCashuP2pkPubkey('not-a-key')).toBe(false);
  });
});
