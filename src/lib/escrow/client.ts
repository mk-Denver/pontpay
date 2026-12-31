/**
 * Generic pontmore/escrow-http@1 client.
 *
 * HTTPS + JSON + NIP-98. Paths are appended to the OpenAPI servers[0].url prefix.
 * Provider-specific operation names are not used.
 */

import type { NostrEvent } from '@nostrify/nostrify';
import {
  ESCROW_HTTP_CONTRACT,
  EscrowHttpError,
  isEscrowErrorCode,
  type BindRequest,
  type CoordinationStatus,
  type FundingInstructions,
  type FundingSubmission,
  type InterfaceDocument,
  type PayoutTargetRequest,
  type QuoteRequest,
  type RecoveryResponse,
  type RefundTargetRequest,
  type SignedQuote,
  HEX64_PATTERN,
} from '@/lib/escrow/contract';
import { assertSafeBaseUrl, safeFetchJson } from '@/lib/escrow/fetchSafety';
import { parseSignedQuote } from '@/lib/escrow/quote';

const NIP98_KIND = 27235;
const REQUEST_TIMEOUT_MS = 30_000;

export interface Nip98Signer {
  signEvent(template: {
    kind: number;
    content: string;
    tags: string[][];
    created_at: number;
  }): Promise<NostrEvent>;
}

export interface EscrowHttpClientOptions {
  baseUrl: string;
  signer?: Nip98Signer | null;
  fetchImpl?: typeof fetch;
}

export interface QuoteResult {
  envelope: SignedQuote;
  /** Exact UTF-8 response bytes as returned by the service. */
  envelopeBytes: string;
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function encodeAuthHeader(event: NostrEvent): string {
  const json = JSON.stringify(event);
  return `Nostr ${btoa(unescape(encodeURIComponent(json)))}`;
}

async function sha256Hex(body: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return bytesToHex(hash);
}

function parseErrorBody(text: string, status: number): EscrowHttpError {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const code = isEscrowErrorCode(parsed.code) ? parsed.code : 'unknown';
    const message = typeof parsed.message === 'string' && parsed.message
      ? parsed.message
      : `Escrow request failed (${status})`;
    const retryable = parsed.retryable === true || status === 429 || status === 503;
    const coordinationId = typeof parsed.coordination_id === 'string' ? parsed.coordination_id : null;
    return new EscrowHttpError({
      code,
      message,
      coordinationId,
      retryable,
      httpStatus: status,
    });
  } catch {
    return new EscrowHttpError({
      code: 'unknown',
      message: `Escrow request failed (${status})`,
      retryable: status === 429 || status === 503,
      httpStatus: status,
    });
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new Error(`${label} is not an object`);
  return value as Record<string, unknown>;
}

export class EscrowHttpClient {
  readonly baseUrl: string;
  private readonly signer: Nip98Signer | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options: EscrowHttpClientOptions) {
    this.baseUrl = assertSafeBaseUrl(options.baseUrl);
    this.signer = options.signer ?? null;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async signNip98(method: string, url: string, body?: string): Promise<string> {
    if (!this.signer) throw new Error('NIP-98 signer is required for this operation');
    const tags: string[][] = [
      ['u', url],
      ['method', method.toUpperCase()],
    ];
    if (body !== undefined) {
      tags.push(['payload', await sha256Hex(body)]);
    }
    const event = await this.signer.signEvent({
      kind: NIP98_KIND,
      content: '',
      tags,
      created_at: Math.floor(Date.now() / 1000),
    });
    return encodeAuthHeader(event);
  }

  private async request(opts: {
    method: string;
    path: string;
    body?: unknown;
    auth: boolean;
    mutating?: boolean;
    allowEmpty?: boolean;
  }): Promise<{ status: number; text: string; json: unknown }> {
    const url = this.url(opts.path);
    const bodyStr = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string> = {};
    if (bodyStr !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.auth) headers.Authorization = await this.signNip98(opts.method, url, bodyStr);

    const attempt = async (): Promise<{ status: number; text: string; json: unknown }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await this.fetchImpl(url, {
          method: opts.method,
          headers,
          body: bodyStr,
          signal: controller.signal,
        });
        const text = await res.text();
        if (!res.ok) throw parseErrorBody(text, res.status);
        if (opts.allowEmpty && (res.status === 204 || text.length === 0)) {
          return { status: res.status, text, json: null };
        }
        let json: unknown = null;
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            throw new Error('Escrow response is not valid JSON');
          }
        }
        return { status: res.status, text, json };
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      return await attempt();
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === 'AbortError';
      const retryableHttp = err instanceof EscrowHttpError && err.retryable;
      if (opts.mutating && (timedOut || retryableHttp)) {
        return await attempt();
      }
      throw err;
    }
  }

  async getInterface(): Promise<InterfaceDocument> {
    const fetched = await safeFetchJson(this.url('/interface'), 'GET /interface', undefined, this.fetchImpl);
    const doc = asRecord(fetched.json, 'interface document');
    if (doc.contract !== ESCROW_HTTP_CONTRACT) {
      throw new Error('Live interface contract mismatch');
    }
    if (doc.base_url !== this.baseUrl) {
      throw new Error('Live interface base_url does not match the descriptor');
    }
    if (doc.auth !== 'nip98') throw new Error('Live interface auth must be nip98');
    if (typeof doc.escrow_pubkey !== 'string') throw new Error('Live interface missing escrow_pubkey');
    return doc as unknown as InterfaceDocument;
  }

  async getOpenApi(): Promise<Record<string, unknown>> {
    const fetched = await safeFetchJson(this.url('/openapi.json'), 'GET /openapi.json', undefined, this.fetchImpl);
    return asRecord(fetched.json, 'OpenAPI document');
  }

  async createQuote(request: QuoteRequest): Promise<QuoteResult> {
    const res = await this.request({
      method: 'POST',
      path: '/quotes',
      body: request,
      auth: true,
      mutating: true,
    });
    const envelope = parseSignedQuote(res.json);
    return { envelope, envelopeBytes: res.text };
  }

  /**
   * Retrieve the exact signed-quote envelope whose sha256-bytes@1 digest
   * equals the root commitments.quote value. `{digest}` is the 64 lowercase
   * hex characters without the `sha256:` prefix.
   */
  async getQuote(digest: string): Promise<QuoteResult> {
    const hex = digest.startsWith('sha256:') ? digest.slice('sha256:'.length) : digest;
    if (!HEX64_PATTERN.test(hex)) {
      throw new Error('Quote digest must be 64 lowercase hex characters');
    }
    const res = await this.request({
      method: 'GET',
      path: `/quotes/${encodeURIComponent(hex)}`,
      auth: true,
    });
    const envelope = parseSignedQuote(res.json);
    return { envelope, envelopeBytes: res.text };
  }

  async bindCoordination(request: BindRequest): Promise<CoordinationStatus> {
    const res = await this.request({
      method: 'POST',
      path: '/coordinations',
      body: request,
      auth: true,
      mutating: true,
    });
    return asRecord(res.json, 'coordination status') as unknown as CoordinationStatus;
  }

  async getCoordination(coordinationId: string): Promise<CoordinationStatus> {
    const res = await this.request({
      method: 'GET',
      path: `/coordinations/${encodeURIComponent(coordinationId)}`,
      auth: true,
    });
    return asRecord(res.json, 'coordination status') as unknown as CoordinationStatus;
  }

  async submitAction(coordinationId: string, event: NostrEvent): Promise<CoordinationStatus> {
    const res = await this.request({
      method: 'POST',
      path: `/coordinations/${encodeURIComponent(coordinationId)}/actions`,
      body: { event },
      auth: true,
      mutating: true,
    });
    return asRecord(res.json, 'coordination status') as unknown as CoordinationStatus;
  }

  async getFundingInstructions(coordinationId: string): Promise<FundingInstructions> {
    const res = await this.request({
      method: 'GET',
      path: `/coordinations/${encodeURIComponent(coordinationId)}/funding-instructions`,
      auth: true,
    });
    return asRecord(res.json, 'funding instructions') as unknown as FundingInstructions;
  }

  async submitFunding(coordinationId: string, submission: FundingSubmission): Promise<CoordinationStatus> {
    const res = await this.request({
      method: 'POST',
      path: `/coordinations/${encodeURIComponent(coordinationId)}/funding`,
      body: submission,
      auth: true,
      mutating: true,
    });
    return asRecord(res.json, 'coordination status') as unknown as CoordinationStatus;
  }

  /** Settlement destination only. Refund destinations use putRefundTarget. */
  async putPayout(coordinationId: string, payout: PayoutTargetRequest): Promise<void> {
    await this.request({
      method: 'PUT',
      path: `/coordinations/${encodeURIComponent(coordinationId)}/payout`,
      body: payout,
      auth: true,
      mutating: true,
      allowEmpty: true,
    });
  }

  async putRefundTarget(coordinationId: string, refundTarget: RefundTargetRequest): Promise<void> {
    await this.request({
      method: 'PUT',
      path: `/coordinations/${encodeURIComponent(coordinationId)}/refund-target`,
      body: refundTarget,
      auth: true,
      mutating: true,
      allowEmpty: true,
    });
  }

  async getRecovery(coordinationId: string): Promise<RecoveryResponse> {
    const res = await this.request({
      method: 'GET',
      path: `/coordinations/${encodeURIComponent(coordinationId)}/recovery`,
      auth: true,
    });
    return asRecord(res.json, 'recovery') as unknown as RecoveryResponse;
  }
}

/** Confirm the live interface document matches the selected descriptor revision. */
export function assertInterfaceMatchesDescriptor(
  live: InterfaceDocument,
  descriptor: {
    base_url: string;
    required_capabilities: string[];
    optional_capabilities: string[];
    networks: string[];
  },
): void {
  if (live.contract !== ESCROW_HTTP_CONTRACT) {
    throw new Error('Live interface contract mismatch');
  }
  if (live.base_url !== descriptor.base_url) {
    throw new Error('Live interface base_url mismatch');
  }
  if (live.auth !== 'nip98') throw new Error('Live interface auth mismatch');
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().join() === [...b].sort().join();
  if (!sameSet(live.required_capabilities, descriptor.required_capabilities)) {
    throw new Error('Live interface required_capabilities do not match the descriptor');
  }
  if (!sameSet(live.optional_capabilities, descriptor.optional_capabilities)) {
    throw new Error('Live interface optional_capabilities do not match the descriptor');
  }
  if (!sameSet(live.networks, descriptor.networks)) {
    throw new Error('Live interface networks do not match the descriptor');
  }
}
