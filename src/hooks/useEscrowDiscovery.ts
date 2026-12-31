/**
 * useEscrowDiscovery — query Nostr relays for kind 30361 escrow descriptors
 * (PIP-01). Used by agents and customers to discover escrow services they can
 * transact through.
 *
 * Pass an optional array of relay URLs to query specific relays instead of
 * the default pool.
 */

import { useNostr } from '@nostrify/react';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import {
  PONTMORE_ESCROW_KIND,
  parsePontmoreEscrow,
  isDescriptorSelectable,
  type PontmoreEscrow,
} from '@/lib/pontmore';
import { evaluateEscrowEvent, loadEnvConfiguredDescriptorEvents } from '@/lib/escrow/selection';
import type { NostrEvent } from '@nostrify/nostrify';

export function useEscrowDiscovery(relays?: string[], configuredEvents: NostrEvent[] = []) {
  const { nostr } = useNostr();

  const relayKey = relays?.slice().sort().join(',') ?? 'pool';
  const configuredKey = configuredEvents.map((e) => e.id).sort().join(',');

  const { data: escrows, ...query } = useQuery<PontmoreEscrow[], Error>({
    queryKey: ['pontmore', 'escrows', relayKey, configuredKey],
    queryFn: async (c) => {
      const target = relays && relays.length > 0
        ? nostr.group(relays)
        : nostr;

      const events = await target.query(
        [{ kinds: [PONTMORE_ESCROW_KIND], limit: 50 }],
        { signal: c.signal },
      );

      const configured = [
        ...configuredEvents,
        ...loadEnvConfiguredDescriptorEvents(),
      ];
      const seen = new Set(events.map((e) => e.id));
      for (const event of configured) {
        if (!seen.has(event.id)) {
          events.push(event);
          seen.add(event.id);
        }
      }

      return events
        .map(parsePontmoreEscrow)
        .filter((e): e is PontmoreEscrow => e !== null)
        .sort((a, b) => {
          const aContract = a.signedEvent
            ? evaluateEscrowEvent(a.signedEvent as NostrEvent).kind === 'contract' ? 1 : 0
            : 0;
          const bContract = b.signedEvent
            ? evaluateEscrowEvent(b.signedEvent as NostrEvent).kind === 'contract' ? 1 : 0
            : 0;
          if (aContract !== bContract) return bContract - aContract;
          return b.event.created_at - a.event.created_at;
        });
    },
    staleTime: Infinity,
    refetchOnMount: false,
  });

  /** Escrows that are still selectable (not expired). */
  const activeEscrows = useMemo(
    () => (escrows ?? []).filter((e) => isDescriptorSelectable(e)),
    [escrows],
  );

  /** Escrows that can be invoked: contract descriptors first, then legacy schema-only ones. */
  const standaloneEscrows = useMemo(
    () => activeEscrows.filter((e) => {
      if (!e.signedEvent) return !!e.service?.schema?.url;
      return evaluateEscrowEvent(e.signedEvent as NostrEvent).ok;
    }),
    [activeEscrows],
  );

  /** Selectable descriptors rejected by contract or capability rules, with reasons. */
  const rejectedEscrows = useMemo(
    () => activeEscrows
      .map((escrow) => {
        if (!escrow.signedEvent) {
          return { escrow, reason: 'Descriptor event is missing a signature' };
        }
        const result = evaluateEscrowEvent(escrow.signedEvent as NostrEvent);
        return result.ok ? null : { escrow, reason: result.reason ?? 'Rejected' };
      })
      .filter((row): row is { escrow: PontmoreEscrow; reason: string } => row !== null),
    [activeEscrows],
  );

  return {
    escrows: escrows ?? [],
    standaloneEscrows,
    rejectedEscrows,
    activeEscrows,
    ...query,
  };
}

/** Fetch a single escrow by pubkey and optional d-tag. */
export function useEscrow(
  pubkey: string | undefined,
  dTag: string = 'escrow',
) {
  const { nostr } = useNostr();

  return useQuery<PontmoreEscrow | null, Error>({
    queryKey: ['pontmore', 'escrow', pubkey ?? '', dTag],
    queryFn: async (c) => {
      if (!pubkey) return null;
      const [event] = await nostr.query(
        [{ kinds: [PONTMORE_ESCROW_KIND], authors: [pubkey], '#d': [dTag], limit: 1 }],
        { signal: c.signal },
      );
      if (!event) return null;
      return parsePontmoreEscrow(event);
    },
    enabled: !!pubkey,
    staleTime: Infinity,
    refetchOnMount: false,
  });
}
