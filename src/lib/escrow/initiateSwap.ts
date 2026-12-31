import type { NostrEvent } from '@nostrify/nostrify';
import type { PontmoreEscrow } from '@/lib/pontmore';
import { parsePontmoreEscrow } from '@/lib/pontmore';
import type { StoredQuote } from '@/hooks/useEscrowConnection';
import type { EscrowConnection } from '@/hooks/useEscrowConnection';

export async function ensureConnectedEscrow(opts: {
  descriptorEvent: NostrEvent;
  connection: EscrowConnection | null;
  connect: (escrow: PontmoreEscrow) => Promise<EscrowConnection | void>;
}): Promise<PontmoreEscrow> {
  const descriptor = parsePontmoreEscrow(opts.descriptorEvent);
  if (!descriptor) throw new Error('Invalid escrow descriptor');
  const already =
    opts.connection
    && opts.connection.pubkey === descriptor.event.pubkey
    && opts.connection.d === descriptor.d
    && (!opts.connection.descriptorEvent || opts.connection.descriptorEvent.id === opts.descriptorEvent.id);
  if (!already) {
    await opts.connect(descriptor);
  }
  return descriptor;
}

export function quoteCommitments(quote: StoredQuote): { quote: { algorithm: string; digest: string } } {
  return {
    quote: {
      algorithm: 'sha256-bytes@1',
      digest: quote.digest,
    },
  };
}
