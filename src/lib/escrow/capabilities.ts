/**
 * Capability selection for funding and payout. Dispatch is by advertised
 * capability identifier, never by escrow_type or provider name.
 */

import {
  CLIENT_SUPPORTED_CAPABILITIES,
  FUNDING_BOLT11,
  FUNDING_CAPABILITIES,
  PAYOUT_BOLT11,
  PAYOUT_CAPABILITIES,
  PAYOUT_CASHU_P2PK,
  PAYOUT_LIGHTNING_ADDRESS,
  isFundingCapability,
  isPayoutCapability,
} from '@/lib/escrow/contract';

export interface CapabilitySelection {
  funding: string;
  payout: string;
  network: string;
}

function advertisedSet(required: string[], optional: string[]): Set<string> {
  return new Set([...required, ...optional]);
}

/** Pick a funding capability the client supports from the descriptor advertisement. */
export function selectFundingCapability(
  required: string[],
  optional: string[],
  preferred?: string,
): string {
  const advertised = advertisedSet(required, optional);
  if (preferred && advertised.has(preferred) && CLIENT_SUPPORTED_CAPABILITIES.includes(preferred) && isFundingCapability(preferred)) {
    return preferred;
  }
  for (const cap of required) {
    if (isFundingCapability(cap) && CLIENT_SUPPORTED_CAPABILITIES.includes(cap)) return cap;
  }
  for (const cap of optional) {
    if (isFundingCapability(cap) && CLIENT_SUPPORTED_CAPABILITIES.includes(cap)) return cap;
  }
  throw new Error('No mutually supported funding capability');
}

/** Pick a payout capability the client supports from the descriptor advertisement. */
export function selectPayoutCapability(
  required: string[],
  optional: string[],
  preferred?: string,
): string {
  const advertised = advertisedSet(required, optional);
  if (preferred && advertised.has(preferred) && CLIENT_SUPPORTED_CAPABILITIES.includes(preferred) && isPayoutCapability(preferred)) {
    return preferred;
  }
  const preferenceOrder = [PAYOUT_CASHU_P2PK, PAYOUT_LIGHTNING_ADDRESS, PAYOUT_BOLT11];
  for (const cap of required) {
    if (isPayoutCapability(cap) && CLIENT_SUPPORTED_CAPABILITIES.includes(cap)) return cap;
  }
  for (const cap of preferenceOrder) {
    if (advertised.has(cap) && CLIENT_SUPPORTED_CAPABILITIES.includes(cap)) return cap;
  }
  for (const cap of optional) {
    if (isPayoutCapability(cap) && CLIENT_SUPPORTED_CAPABILITIES.includes(cap)) return cap;
  }
  throw new Error('No mutually supported payout capability');
}

/** Choose a quote network compatible with the descriptor and funding capability. */
export function selectQuoteNetwork(
  networks: string[],
  fundingCapability: string,
  preferred?: string,
): string {
  if (preferred && networks.includes(preferred)) return preferred;
  if (fundingCapability === FUNDING_BOLT11 && networks.includes('lightning')) return 'lightning';
  if (fundingCapability !== FUNDING_BOLT11 && networks.includes('cashu')) return 'cashu';
  if (networks[0]) return networks[0];
  throw new Error('Descriptor advertises no networks');
}

export function selectCapabilities(
  required: string[],
  optional: string[],
  networks: string[],
  preferredNetwork?: string,
): CapabilitySelection {
  const funding = selectFundingCapability(required, optional);
  const payout = selectPayoutCapability(required, optional);
  const network = selectQuoteNetwork(networks, funding, preferredNetwork);
  return { funding, payout, network };
}

export function advertisedCapabilities(required: string[], optional: string[]): string[] {
  return [...required, ...optional];
}

export function clientSupportsFundingOrPayout(capability: string): boolean {
  return (FUNDING_CAPABILITIES as readonly string[]).includes(capability)
    || (PAYOUT_CAPABILITIES as readonly string[]).includes(capability);
}
