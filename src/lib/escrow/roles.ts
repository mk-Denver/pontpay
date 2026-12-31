import {
  getParticipantByRole,
  type PontmoreCoordination,
} from '@/lib/pontmore';

export function bitcoinProviderPubkey(coord: PontmoreCoordination): string | undefined {
  const role = coord.terms.direction === 'fiat_to_btc' ? 'swap/agent' : 'swap/customer';
  return getParticipantByRole(coord.participants, role);
}

export function bitcoinRecipientPubkey(coord: PontmoreCoordination): string | undefined {
  const role = coord.terms.direction === 'fiat_to_btc' ? 'swap/customer' : 'swap/agent';
  return getParticipantByRole(coord.participants, role);
}

export function isBitcoinProvider(coord: PontmoreCoordination, pubkey: string): boolean {
  return bitcoinProviderPubkey(coord) === pubkey;
}

export function isBitcoinRecipient(coord: PontmoreCoordination, pubkey: string): boolean {
  return bitcoinRecipientPubkey(coord) === pubkey;
}
