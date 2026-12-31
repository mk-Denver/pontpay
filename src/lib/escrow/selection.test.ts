import { describe, expect, it } from 'vitest';
import { evaluateDescriptorSelection } from '@/lib/escrow/selection';
import type { PontmoreEscrow } from '@/lib/pontmore';
import { CLIENT_SUPPORTED_CAPABILITIES } from '@/lib/escrow/contract';

function escrowFromContent(content: Record<string, unknown>): PontmoreEscrow {
  return {
    event: { id: 'a'.repeat(64), pubkey: 'b'.repeat(64), kind: 30361, created_at: 1 },
    d: 'escrow',
    version: typeof content.version === 'number' ? content.version : 1,
    escrowType: typeof content.escrow_type === 'string' ? content.escrow_type : '',
    networks: Array.isArray(content.networks) ? content.networks as string[] : [],
    expiresAt: typeof content.expires_at === 'number' ? content.expires_at : 0,
    service: content.service as PontmoreEscrow['service'],
  };
}

const lightning = {
  version: 1,
  escrow_type: 'custodial_escrow',
  networks: ['lightning'],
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
    optional_capabilities: ['pontmore/coordination-relay@1'],
    schema: {
      type: 'openapi',
      url: 'https://escrow-a.example/pontmore/escrow-http/v1/openapi.json',
    },
  },
  expires_at: 1780000000,
};

const cashu = {
  version: 1,
  escrow_type: 'cashu_escrow',
  networks: ['cashu', 'lightning'],
  service: {
    contract: 'pontmore/escrow-http@1',
    base_url: 'https://escrow-b.example/pontmore/escrow-http/v1',
    auth: 'nip98',
    required_capabilities: [
      'pontmore/escrow-http@1',
      'pontmore/quote@1',
      'pontmore/funding-cashu-p2pk@1',
      'pontmore/payout-cashu-p2pk@1',
    ],
    optional_capabilities: ['pontmore/payout-bolt11@1', 'pontmore/coordination-relay@1'],
    schema: {
      type: 'openapi',
      url: 'https://escrow-b.example/pontmore/escrow-http/v1/openapi.json',
    },
  },
  expires_at: 1780000000,
};

describe('escrow descriptor selection', () => {
  const now = 1770000000;

  it('accepts a custodial Lightning descriptor', () => {
    const result = evaluateDescriptorSelection(escrowFromContent(lightning), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(true);
  });

  it('accepts a Cashu descriptor with the same client capabilities', () => {
    const result = evaluateDescriptorSelection(escrowFromContent(cashu), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects an unknown required capability', () => {
    const descriptor = {
      ...cashu,
      service: {
        ...cashu.service,
        required_capabilities: [...cashu.service.required_capabilities, 'example/unknown-required@1'],
      },
    };
    const result = evaluateDescriptorSelection(escrowFromContent(descriptor), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/required capability/);
  });

  it('accepts a legacy schema-only descriptor', () => {
    const result = evaluateDescriptorSelection(escrowFromContent({
      version: 1,
      escrow_type: 'custodial_escrow',
      networks: ['lightning'],
      expires_at: 1780000000,
      service: {
        schema: {
          type: 'openapi',
          url: 'https://api.staging.example/escrow/openapi.json',
        },
      },
    }), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('legacy');
  });

  it('still rejects a contract descriptor with an unknown required capability', () => {
    const descriptor = {
      ...lightning,
      service: {
        ...lightning.service,
        required_capabilities: [...lightning.service.required_capabilities, 'example/unknown-required@1'],
      },
    };
    const result = evaluateDescriptorSelection(escrowFromContent(descriptor), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(false);
  });

  it('ignores an unknown optional capability', () => {
    const descriptor = {
      ...lightning,
      service: {
        ...lightning.service,
        optional_capabilities: ['example/unknown-optional@1'],
      },
    };
    const result = evaluateDescriptorSelection(escrowFromContent(descriptor), {
      now,
      supportedCapabilities: CLIENT_SUPPORTED_CAPABILITIES,
    });
    expect(result.ok).toBe(true);
  });
});
