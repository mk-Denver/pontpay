/**
 * PIP-01 descriptor selection for pontmore/escrow-http@1.
 *
 * Descriptor content stays upstream-shaped: `service` contains only `schema`.
 * A contract escrow is detected by `["t", "pontmore-contract:pontmore/escrow-http@1"]`.
 * Capabilities and auth come from GET /interface after resolving servers[0].url.
 * No contract tag means legacy schema invocation.
 */

import type { NostrEvent } from '@nostrify/nostrify';
import {
  CAPABILITY_ID_PATTERN,
  CLIENT_SUPPORTED_CAPABILITIES,
  ESCROW_HTTP_CONTRACT,
  FUNDING_CAPABILITIES,
  PAYOUT_CAPABILITIES,
  QUOTE_CAPABILITY,
  type InterfaceDocument,
} from '@/lib/escrow/contract';
import { assertSafeBaseUrl, assertSafeHttpsUrl, safeFetchJson } from '@/lib/escrow/fetchSafety';
import type { PontmoreEscrow, PontmoreEscrowService } from '@/lib/pontmore';
import { isDescriptorSelectable, parsePontmoreEscrow } from '@/lib/pontmore';

export type EscrowSelectionKind = 'contract' | 'legacy';

export interface SelectionResult {
  ok: boolean;
  reason?: string;
  kind?: EscrowSelectionKind;
}

export const CONTRACT_TAG_PREFIX = 'pontmore-contract:';

/** Fields written into `service` by the earlier revision of this branch. */
const PREVIOUS_BRANCH_SERVICE_KEYS = new Set([
  'schema',
  'contract',
  'base_url',
  'auth',
  'required_capabilities',
  'optional_capabilities',
]);

const BASELINE_PATHS: Array<{ path: string; method: string }> = [
  { path: '/interface', method: 'get' },
  { path: '/openapi.json', method: 'get' },
  { path: '/quotes', method: 'post' },
  { path: '/coordinations', method: 'post' },
  { path: '/coordinations/{coordination_id}', method: 'get' },
  { path: '/coordinations/{coordination_id}/actions', method: 'post' },
  { path: '/coordinations/{coordination_id}/funding-instructions', method: 'get' },
  { path: '/coordinations/{coordination_id}/funding', method: 'post' },
  { path: '/coordinations/{coordination_id}/payout', method: 'put' },
  { path: '/coordinations/{coordination_id}/recovery', method: 'get' },
];

/** Added by the latest escrow-http@1 revision. Missing paths fall back at runtime. */
export const ADDITIVE_CONTRACT_PATHS: Array<{ path: string; method: string }> = [
  { path: '/quotes/{digest}', method: 'get' },
  { path: '/coordinations/{coordination_id}/refund-target', method: 'put' },
];

function uniqueStrings(values: string[]): boolean {
  return new Set(values).size === values.length;
}

function hasCapability(list: string[], id: string): boolean {
  return list.includes(id);
}

function hasAny(list: string[], ids: readonly string[]): boolean {
  return ids.some((id) => list.includes(id));
}

export function serviceContainsOnlySchema(serviceKeys: string[] | undefined): boolean {
  if (!serviceKeys || serviceKeys.length === 0) return false;
  return serviceKeys.every((key) => key === 'schema');
}

/** Earlier branch descriptors stored contract fields beside schema. */
export function isPreviousBranchServiceShape(serviceKeys: string[] | undefined): boolean {
  if (!serviceKeys || serviceKeys.length === 0) return false;
  if (serviceContainsOnlySchema(serviceKeys)) return false;
  return serviceKeys.every((key) => PREVIOUS_BRANCH_SERVICE_KEYS.has(key));
}

export function advertisesEscrowHttpContract(contractTagValues: string[] | undefined): boolean {
  return (contractTagValues ?? []).includes(ESCROW_HTTP_CONTRACT);
}

/** Structural checks that do not require a network fetch. */
export function evaluateDescriptorSelection(
  escrow: PontmoreEscrow,
  opts?: {
    now?: number;
    supportedCapabilities?: readonly string[];
    contractTagValues?: string[];
    networkTagValues?: string[];
    /** Load descriptors saved by the earlier revision of this branch. */
    allowPreviousBranchServiceFields?: boolean;
  },
): SelectionResult {
  const now = opts?.now ?? Math.floor(Date.now() / 1000);

  if (escrow.version !== 1) {
    return { ok: false, reason: 'Unsupported descriptor version' };
  }
  if (!escrow.escrowType) {
    return { ok: false, reason: 'Descriptor missing escrow_type' };
  }
  if (escrow.networks.length === 0) {
    return { ok: false, reason: 'Descriptor missing networks' };
  }
  if (!isDescriptorSelectable(escrow, now)) {
    return { ok: false, reason: 'Descriptor is expired' };
  }

  if (opts?.networkTagValues) {
    for (const tagged of opts.networkTagValues) {
      if (!escrow.networks.includes(tagged)) {
        return { ok: false, reason: 'pontmore-network tag is absent from content.networks' };
      }
    }
  }

  const service = escrow.service;
  if (!service?.schema?.url) {
    return { ok: false, reason: 'Descriptor has no service schema' };
  }

  const serviceKeys = escrow.serviceKeys ?? Object.keys(service).filter((key) => {
    const value = service[key as keyof PontmoreEscrowService];
    return value !== undefined;
  });
  const schemaOnly = serviceContainsOnlySchema(serviceKeys);
  const previousBranch = isPreviousBranchServiceShape(serviceKeys);
  if (!schemaOnly && !(opts?.allowPreviousBranchServiceFields !== false && previousBranch)) {
    return { ok: false, reason: 'service must contain only schema' };
  }

  if (service.schema.type !== 'openapi' && service.schema.type !== 'asyncapi') {
    return { ok: false, reason: `Unsupported schema type: ${service.schema.type}` };
  }
  try {
    assertSafeHttpsUrl(service.schema.url, 'service.schema.url');
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'Unsafe service URL' };
  }

  const tags = opts?.contractTagValues ?? [];
  for (const tagged of tags) {
    if (tagged !== ESCROW_HTTP_CONTRACT) {
      return { ok: false, reason: `Unsupported contract identifier: ${tagged}` };
    }
  }

  const taggedContract = advertisesEscrowHttpContract(tags);
  const previousBranchContract = previousBranch && service.contract === ESCROW_HTTP_CONTRACT;
  if (!taggedContract && !previousBranchContract) {
    return { ok: true, kind: 'legacy' };
  }

  if (service.schema.type !== 'openapi') {
    return { ok: false, reason: 'Common-contract descriptors must use an OpenAPI schema' };
  }

  return { ok: true, kind: 'contract' };
}

/**
 * Validate GET /interface after the contract OpenAPI servers[0].url is known.
 * Unknown required capabilities are rejected. Unknown optional capabilities are ignored.
 */
export function evaluateInterfaceDocument(
  live: InterfaceDocument,
  opts: {
    baseUrl: string;
    networks: string[];
    supportedCapabilities?: readonly string[];
  },
): SelectionResult {
  const supported = opts.supportedCapabilities ?? CLIENT_SUPPORTED_CAPABILITIES;
  if (live.contract !== ESCROW_HTTP_CONTRACT) {
    return { ok: false, reason: `Unsupported contract identifier: ${live.contract}` };
  }
  if (live.auth !== 'nip98') {
    return { ok: false, reason: 'interface auth must be nip98' };
  }
  if (live.base_url !== opts.baseUrl) {
    return { ok: false, reason: 'Live interface base_url does not match servers[0].url' };
  }
  const required = live.required_capabilities ?? [];
  const optional = live.optional_capabilities ?? [];
  if (required.length === 0) {
    return { ok: false, reason: 'required_capabilities must be a non-empty array' };
  }
  if (!uniqueStrings(required) || !uniqueStrings(optional)) {
    return { ok: false, reason: 'Capability identifiers must be unique' };
  }
  for (const id of [...required, ...optional]) {
    if (!CAPABILITY_ID_PATTERN.test(id)) {
      return { ok: false, reason: `Invalid capability identifier: ${id}` };
    }
  }
  for (const id of required) {
    if (optional.includes(id)) {
      return { ok: false, reason: 'required_capabilities and optional_capabilities must be disjoint' };
    }
  }
  if (!hasCapability(required, ESCROW_HTTP_CONTRACT) || !hasCapability(required, QUOTE_CAPABILITY)) {
    return { ok: false, reason: 'required_capabilities must include escrow-http@1 and quote@1' };
  }
  if (!hasAny(required, FUNDING_CAPABILITIES) || !hasAny(required, PAYOUT_CAPABILITIES)) {
    return { ok: false, reason: 'required_capabilities must include a funding and a payout capability' };
  }
  for (const id of required) {
    if (!supported.includes(id)) {
      return { ok: false, reason: `Unknown or unsupported required capability: ${id}` };
    }
  }
  const advertised = [...required, ...optional];
  const clientHasFunding = FUNDING_CAPABILITIES.some(
    (cap) => supported.includes(cap) && advertised.includes(cap),
  );
  const clientHasPayout = PAYOUT_CAPABILITIES.some(
    (cap) => supported.includes(cap) && advertised.includes(cap),
  );
  if (!clientHasFunding || !clientHasPayout) {
    return { ok: false, reason: 'Client wallet support does not cover an advertised funding and payout capability' };
  }
  if (live.networks.length > 0) {
    const sameNetworks = live.networks.length === opts.networks.length
      && [...live.networks].sort().join() === [...opts.networks].sort().join();
    if (!sameNetworks) {
      return { ok: false, reason: 'Live interface networks do not match the descriptor' };
    }
  }
  return { ok: true, kind: 'contract' };
}

export function contractTagsFromEvent(event: { tags: string[][] }): string[] {
  return event.tags
    .filter(([n, v]) => n === 't' && typeof v === 'string' && v.startsWith(CONTRACT_TAG_PREFIX))
    .map(([, v]) => v.slice(CONTRACT_TAG_PREFIX.length));
}

export function networkTagsFromEvent(event: { tags: string[][] }): string[] {
  return event.tags
    .filter(([n, v]) => n === 't' && typeof v === 'string' && v.startsWith('pontmore-network:'))
    .map(([, v]) => v.replace('pontmore-network:', ''));
}

export function evaluateEscrowEvent(
  event: NostrEvent,
  opts?: {
    now?: number;
    supportedCapabilities?: readonly string[];
    allowPreviousBranchServiceFields?: boolean;
  },
): SelectionResult & { escrow?: PontmoreEscrow } {
  const escrow = parsePontmoreEscrow(event);
  if (!escrow) return { ok: false, reason: 'Event is not a PIP-01 escrow descriptor' };
  const result = evaluateDescriptorSelection(escrow, {
    now: opts?.now,
    supportedCapabilities: opts?.supportedCapabilities,
    contractTagValues: contractTagsFromEvent(event),
    networkTagValues: networkTagsFromEvent(event),
    allowPreviousBranchServiceFields: opts?.allowPreviousBranchServiceFields ?? true,
  });
  return { ...result, escrow };
}

function schemaDeclaresContract(schema: Record<string, unknown>): boolean {
  if (schema['x-pontmore-contract'] === ESCROW_HTTP_CONTRACT) return true;
  const info = schema.info;
  if (info && typeof info === 'object') {
    const description = (info as Record<string, unknown>).description;
    const title = (info as Record<string, unknown>).title;
    if (typeof description === 'string' && description.includes(ESCROW_HTTP_CONTRACT)) return true;
    if (typeof title === 'string' && title.includes(ESCROW_HTTP_CONTRACT)) return true;
  }
  return false;
}

export function schemaHasOperations(
  schema: Record<string, unknown>,
  operations: Array<{ path: string; method: string }>,
): boolean {
  const paths = schema.paths;
  if (!paths || typeof paths !== 'object') return false;
  const pathMap = paths as Record<string, unknown>;
  for (const { path, method } of operations) {
    const entry = pathMap[path];
    if (!entry || typeof entry !== 'object') return false;
    if (!(method in (entry as Record<string, unknown>))) return false;
  }
  return true;
}

function schemaHasBaselineOperations(schema: Record<string, unknown>): boolean {
  return schemaHasOperations(schema, BASELINE_PATHS);
}

export function baseUrlFromSchema(schema: Record<string, unknown>): string {
  if (!Array.isArray(schema.servers) || schema.servers.length === 0) {
    throw new Error('OpenAPI schema has no servers[0].url');
  }
  const first = schema.servers[0] as Record<string, unknown>;
  if (typeof first.url !== 'string' || !first.url) {
    throw new Error('OpenAPI schema has no servers[0].url');
  }
  return assertSafeBaseUrl(first.url);
}

/** Fetch a legacy schema-only descriptor and resolve its provider endpoint. */
export async function resolveLegacySchemaEndpoint(
  service: PontmoreEscrowService,
): Promise<string> {
  const fetched = await safeFetchJson(service.schema.url, 'service.schema.url');
  if (!fetched.json || typeof fetched.json !== 'object') {
    throw new Error('Schema is not an object');
  }
  const schema = fetched.json as Record<string, unknown>;
  if (service.schema.type === 'openapi') {
    return baseUrlFromSchema(schema);
  }
  throw new Error(`Unsupported schema type: ${service.schema.type}`);
}

export interface ValidatedContractSchema {
  schema: Record<string, unknown>;
  baseUrl: string;
}

/** Fetch the contract OpenAPI and take the operation prefix from servers[0].url. */
export async function validateEscrowSchema(
  service: PontmoreEscrowService,
): Promise<ValidatedContractSchema> {
  const fetched = await safeFetchJson(service.schema.url, 'service.schema.url');
  if (!fetched.json || typeof fetched.json !== 'object') {
    throw new Error('OpenAPI schema is not an object');
  }
  const schema = fetched.json as Record<string, unknown>;
  if (schema.openapi !== '3.1.0' && schema.openapi !== '3.1') {
    const version = typeof schema.openapi === 'string' ? schema.openapi : '';
    if (!version.startsWith('3.1')) {
      throw new Error('OpenAPI document must be version 3.1');
    }
  }
  const baseUrl = baseUrlFromSchema(schema);
  if (service.base_url && service.base_url !== baseUrl) {
    throw new Error('OpenAPI servers[0].url must equal the previously saved service.base_url');
  }
  if (!schemaDeclaresContract(schema)) {
    throw new Error('OpenAPI schema does not declare pontmore/escrow-http@1');
  }
  if (!schemaHasBaselineOperations(schema)) {
    throw new Error('OpenAPI schema is missing a baseline escrow-http operation');
  }
  return { schema, baseUrl };
}

/** Parse configured signed descriptor events from a JSON string. */
export function parseConfiguredDescriptorEvents(raw: string | undefined): NostrEvent[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const events: NostrEvent[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const event = item as Partial<NostrEvent>;
    if (
      typeof event.id === 'string'
      && typeof event.pubkey === 'string'
      && typeof event.kind === 'number'
      && typeof event.content === 'string'
      && typeof event.sig === 'string'
      && Array.isArray(event.tags)
    ) {
      events.push(event as NostrEvent);
    }
  }
  return events;
}

export function loadEnvConfiguredDescriptorEvents(): NostrEvent[] {
  return parseConfiguredDescriptorEvents(import.meta.env.VITE_ESCROW_DESCRIPTOR_EVENTS);
}
