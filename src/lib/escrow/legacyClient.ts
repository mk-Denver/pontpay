/**
 * Legacy adapter for PIP-01 schema-only escrow descriptors.
 *
 * These services predate pontmore/escrow-http@1 and expose the previous
 * PontPay HTTP operations: create, funding_instructions, fund_status,
 * release, refund, cancel, and coordination submit.
 */

import type { NostrEvent } from '@nostrify/nostrify';
import { assertSafeServiceUrl } from '@/lib/escrow/fetchSafety';
import type { Nip98Signer } from '@/lib/escrow/client';

const NIP98_KIND = 27235;
const REQUEST_TIMEOUT_MS = 30_000;

export type LegacyFundingModel = '1_of_2' | '2_of_2';

export interface LegacyCreateEscrowRequest {
  amount_sats: number;
  description: string;
  refund_ln_address?: string;
  application_pubkey?: string;
  idempotency_key?: string;
  funding_model: LegacyFundingModel;
}

export interface LegacyCreateEscrowResponse {
  escrow_id: string;
  state: 'created';
  amount_sats: number;
  funding_model: LegacyFundingModel;
}

export interface LegacyFundingInstructionsResponse {
  escrow_id: string;
  payment_request: string;
  amount_sats: number;
}

export interface LegacyFundStatusResponse {
  escrow_id: string;
  state: string;
  funded: boolean;
}

export interface LegacyCoordinationActionResponse {
  action_id: string;
  action_type: string;
  coordination_id: string;
  state: string;
  terminal: boolean;
}

function encodeAuthHeader(event: NostrEvent): string {
  return `Nostr ${btoa(unescape(encodeURIComponent(JSON.stringify(event))))}`;
}

async function sha256Hex(body: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export class LegacyEscrowClient {
  readonly endpoint: string;
  private readonly signer: Nip98Signer | null;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: { endpoint: string; signer?: Nip98Signer | null; fetchImpl?: typeof fetch }) {
    this.endpoint = opts.endpoint.replace(/\/$/, '');
    assertSafeServiceUrl(this.endpoint, 'legacy escrow endpoint');
    this.signer = opts.signer ?? null;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async signNip98(method: string, url: string, body?: string): Promise<string> {
    if (!this.signer) throw new Error('NIP-98 signer is required for this operation');
    const tags: string[][] = [['u', url], ['method', method.toUpperCase()]];
    if (body) tags.push(['payload', await sha256Hex(body)]);
    const event = await this.signer.signEvent({
      kind: NIP98_KIND,
      content: '',
      tags,
      created_at: Math.floor(Date.now() / 1000),
    });
    return encodeAuthHeader(event);
  }

  private async request<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const url = `${this.endpoint}/${path}`;
    const bodyStr = method === 'GET' ? undefined : JSON.stringify(body ?? {});
    const auth = await this.signNip98(method, url, bodyStr);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: auth,
          ...(bodyStr ? { 'Content-Type': 'application/json' } : {}),
        },
        body: bodyStr,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        let message = `Escrow API error ${res.status}`;
        try {
          const parsed = JSON.parse(text) as { error?: string; message?: string };
          message = parsed.error || parsed.message || message;
        } catch {
          if (text) message = `${message}: ${text.slice(0, 200)}`;
        }
        throw new Error(message);
      }
      return (text ? JSON.parse(text) : {}) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  createEscrow(params: LegacyCreateEscrowRequest): Promise<LegacyCreateEscrowResponse> {
    return this.request('POST', 'create', { ...params });
  }

  getFundingInstructions(escrowId: string): Promise<LegacyFundingInstructionsResponse> {
    return this.request('POST', 'funding_instructions', { escrow_id: escrowId });
  }

  getFundStatus(escrowId: string): Promise<LegacyFundStatusResponse> {
    return this.request('POST', 'fund_status', { escrow_id: escrowId });
  }

  submitCoordinationRoot(event: NostrEvent) {
    return this.request<{ coordination_id: string; state: string; valid: boolean }>('POST', 'coordination/root', { event });
  }

  submitCoordinationAction(event: NostrEvent): Promise<LegacyCoordinationActionResponse> {
    return this.request('POST', 'coordination/action', { event });
  }

  getCoordinationState(coordinationId: string) {
    return this.request<Record<string, unknown>>('GET', `coordination/${encodeURIComponent(coordinationId)}`);
  }
}
