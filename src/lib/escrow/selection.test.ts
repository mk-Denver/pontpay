import { describe, expect, it, vi } from 'vitest';
import {
  evaluateDescriptorSelection,
  evaluateEscrowEvent,
  evaluateInterfaceDocument,
  validateEscrowSchema,
} from '@/lib/escrow/selection';
import type { PontmoreEscrow } from '@/lib/pontmore';
import { CLIENT_SUPPORTED_CAPABILITIES, type InterfaceDocument } from '@/lib/escrow/contract';
import type { NostrEvent } from '@nostrify/nostrify';

function escrowFromContent(content: Record<string, unknown>): PontmoreEscrow {
  const service = content.service && typeof content.service === 'object'
    ? content.service as PontmoreEscrow['service']
    : undefined;
  return {
    event: { id: 'a'.repeat(64), pubkey: 'b'.repeat(64), kind: 30361, created_at: 1 },
    d: 'escrow',
    version: typeof content.version === 'number' ? content.version : 1,
    escrowType: typeof content.escrow_type === 'string' ? content.escrow_type : '',
    networks: Array.isArray(content.networks) ? content.networks as string[] : [],
    expiresAt: typeof content.expires_at === 'number' ? content.expires_at : 0,
    service,
    serviceKeys: service ? Object.keys(content.service as Record<string, unknown>) : undefined,
  };
}

const schemaOnly = {
  version: 1,
  escrow_type: 'custodial_escrow',
  networks: ['lightning'],
  service: {
    schema: {
      type: 'openapi',
      url: 'https://escrow-a.example/pontmore/escrow-http/v1/openapi.json',
    },
  },
  expires_at: 1780000000,
};

const lightningInterface: InterfaceDocument = {
  contract: 'pontmore/escrow-http@1',
  base_url: 'https://escrow-a.example/pontmore/escrow-http/v1',
  auth: 'nip98',
  escrow_pubkey: '3'.repeat(64),
  networks: ['lightning'],
  required_capabilities: [
    'pontmore/escrow-http@1',
    'pontmore/quote@1',
    'pontmore/funding-bolt11@1',
    'pontmore/payout-lightning-address@1',
  ],
  optional_capabilities: ['pontmore/coordination-relay@1'],
};

describe('escrow descriptor selection', () => {
  const now = 1770000000;

  it('detects a contract escrow from the pontmore-contract tag', () => {
    const result = evaluateDescriptorSelection(escrowFromContent(schemaOnly), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
      contractTagValues: ['pontmore/escrow-http@1'],
    });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('contract');
  });

  it('treats a schema-only descriptor with no contract tag as legacy', () => {
    const result = evaluateDescriptorSelection(escrowFromContent(schemaOnly), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
      contractTagValues: [],
    });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('legacy');
  });

  it('rejects a descriptor whose service contains fields other than schema', () => {
    const result = evaluateDescriptorSelection(escrowFromContent({
      ...schemaOnly,
      service: {
        schema: schemaOnly.service.schema,
        operator_note: 'not allowed',
      },
    }), {
      now,
      contractTagValues: ['pontmore/escrow-http@1'],
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/only schema/);
  });

  it('still loads a descriptor saved by the earlier revision of this branch', () => {
    const event = {
      id: 'a'.repeat(64),
      pubkey: 'b'.repeat(64),
      kind: 30361,
      created_at: 1,
      sig: 'c'.repeat(128),
      tags: [
        ['d', 'escrow'],
        ['t', 'pontmore-network:lightning'],
        ['t', 'pontmore-contract:pontmore/escrow-http@1'],
      ],
      content: JSON.stringify({
        version: 1,
        escrow_type: 'custodial_escrow',
        networks: ['lightning'],
        expires_at: 1780000000,
        service: {
          contract: 'pontmore/escrow-http@1',
          base_url: 'https://escrow-a.example/pontmore/escrow-http/v1',
          auth: 'nip98',
          required_capabilities: [
            'pontmore/escrow-http@1',
            'pontmore/quote@1',
            'pontmore/funding-bolt11@1',
            'pontmore/payout-lightning-address@1',
          ],
          optional_capabilities: [],
          schema: schemaOnly.service.schema,
        },
      }),
    } as NostrEvent;
    const result = evaluateEscrowEvent(event, { now });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('contract');
  });

  it('rejects an unsupported contract tag', () => {
    const result = evaluateDescriptorSelection(escrowFromContent(schemaOnly), {
      now,
      contractTagValues: ['pontmore/escrow-http@2'],
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/Unsupported contract/);
  });
});

describe('GET /interface capability selection', () => {
  it('accepts a supported interface document', () => {
    const result = evaluateInterfaceDocument(lightningInterface, {
      baseUrl: lightningInterface.base_url,
      networks: ['lightning'],
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects an unknown required capability from /interface', () => {
    const result = evaluateInterfaceDocument({
      ...lightningInterface,
      required_capabilities: [...lightningInterface.required_capabilities, 'example/unknown-required@1'],
    }, {
      baseUrl: lightningInterface.base_url,
      networks: ['lightning'],
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/required capability/);
  });

  it('ignores an unknown optional capability from /interface', () => {
    const result = evaluateInterfaceDocument({
      ...lightningInterface,
      optional_capabilities: ['example/unknown-optional@1'],
    }, {
      baseUrl: lightningInterface.base_url,
      networks: ['lightning'],
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects an interface whose auth is not nip98', () => {
    const result = evaluateInterfaceDocument({
      ...lightningInterface,
      auth: 'nip98',
      contract: 'pontmore/escrow-http@1',
    }, {
      baseUrl: 'https://other.example/pontmore/escrow-http/v1',
      networks: ['lightning'],
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/servers\[0\]\.url/);
  });
});

describe('contract OpenAPI base URL', () => {
  it('takes the operation prefix from servers[0].url', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'pontmore/escrow-http@1', version: '1' },
      servers: [{ url: 'https://escrow-a.example/pontmore/escrow-http/v1' }],
      paths: {
        '/interface': { get: {} },
        '/openapi.json': { get: {} },
        '/quotes': { post: {} },
        '/coordinations': { post: {} },
        '/coordinations/{coordination_id}': { get: {} },
        '/coordinations/{coordination_id}/actions': { post: {} },
        '/coordinations/{coordination_id}/funding-instructions': { get: {} },
        '/coordinations/{coordination_id}/funding': { post: {} },
        '/coordinations/{coordination_id}/payout': { put: {} },
        '/coordinations/{coordination_id}/recovery': { get: {} },
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchImpl);

    const validated = await validateEscrowSchema({
      schema: {
        type: 'openapi',
        url: 'https://escrow-a.example/pontmore/escrow-http/v1/openapi.json',
      },
    });
    expect(validated.baseUrl).toBe('https://escrow-a.example/pontmore/escrow-http/v1');
    vi.unstubAllGlobals();
  });
});
