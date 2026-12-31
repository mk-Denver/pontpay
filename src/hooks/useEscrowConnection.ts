/**
 * useEscrowConnection — select a PIP-01 descriptor advertising
 * pontmore/escrow-http@1 and invoke it through the generic HTTPS client.
 *
 * Switching escrows at runtime replaces the selected descriptor. In-flight
 * coordinations remain bound to the descriptor revision pinned in their root.
 */

import { useCallback, useMemo, useState } from 'react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import { EscrowHttpClient, assertInterfaceMatchesDescriptor } from '@/lib/escrow/client';
import { LegacyEscrowClient, type LegacyCreateEscrowRequest } from '@/lib/escrow/legacyClient';
import {
  ESCROW_CONNECTION_KEY,
  isLegacyConnection,
  normalizeStoredConnection,
  type EscrowConnection,
} from '@/lib/escrow/connection';
import {
  evaluateEscrowEvent,
  loadEnvConfiguredDescriptorEvents,
  resolveLegacySchemaEndpoint,
  validateEscrowSchema,
} from '@/lib/escrow/selection';
import { verifySignedQuote, quoteCommitmentDigest } from '@/lib/escrow/quote';
import { selectCapabilities } from '@/lib/escrow/capabilities';
import type {
  CoordinationStatus,
  FundingInstructions,
  InterfaceDocument,
  PayoutTargetRequest,
  QuoteRequest,
  RecoveryResponse,
  RefundTargetRequest,
  SignedQuote,
} from '@/lib/escrow/contract';
import { satAmount } from '@/lib/escrow/contract';
import type { PontmoreEscrow } from '@/lib/pontmore';
import { PONTMORE_SWAP_PROFILE } from '@/lib/pontmore';
import { isMissingContractOperation } from '@/lib/escrow/fallback';
import {
  nip17QuoteEnvelope,
  resolveAndVerifyAcceptedQuote,
} from '@/lib/escrow/acceptQuote';
import type { PontmoreCoordination } from '@/lib/pontmore';

const CONNECTION_KEY = ESCROW_CONNECTION_KEY;
const CONFIGURED_KEY = 'pontpay-configured-escrow-events';
const QUOTE_STORE_KEY = 'pontpay-escrow-quotes';

export type { EscrowConnection };
export { isLegacyConnection };

export interface StoredQuote {
  coordinationHint?: string;
  envelope: SignedQuote;
  envelopeBytes: string;
  request: QuoteRequest;
  digest: string;
}

function asNostrEvent(escrow: PontmoreEscrow): NostrEvent {
  if (!escrow.signedEvent) {
    throw new Error('Descriptor is missing the signed event required to bind a coordination');
  }
  return escrow.signedEvent as NostrEvent;
}

export function useEscrowConnection() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const [connection, setConnection] = useLocalStorage<EscrowConnection | null>(
    CONNECTION_KEY,
    null,
    {
      serialize: JSON.stringify,
      deserialize: (raw) => normalizeStoredConnection(JSON.parse(raw)),
    },
  );
  const [configuredEvents, setConfiguredEvents] = useLocalStorage<NostrEvent[]>(
    CONFIGURED_KEY,
    [],
  );
  const [quotes, setQuotes] = useLocalStorage<Record<string, StoredQuote>>(QUOTE_STORE_KEY, {});
  const [isConnecting, setIsConnecting] = useState(false);

  const isConnected = !!connection && !!user;

  const readConnection = useCallback((): EscrowConnection | null => {
    try {
      const raw = localStorage.getItem(CONNECTION_KEY);
      return raw ? normalizeStoredConnection(JSON.parse(raw)) : connection;
    } catch {
      return connection;
    }
  }, [connection]);

  const clientFor = useCallback((conn: EscrowConnection | null) => {
    if (!conn || isLegacyConnection(conn)) return null;
    return new EscrowHttpClient({
      baseUrl: conn.endpoint,
      signer: user?.signer ?? null,
    });
  }, [user]);

  const legacyClientFor = useCallback((conn: EscrowConnection | null) => {
    if (!conn || !isLegacyConnection(conn)) return null;
    return new LegacyEscrowClient({
      endpoint: conn.endpoint,
      signer: user?.signer ?? null,
    });
  }, [user]);

  const envConfiguredEvents = useMemo(() => loadEnvConfiguredDescriptorEvents(), []);

  const connect = useCallback(
    async (escrow: PontmoreEscrow) => {
      setIsConnecting(true);
      try {
        const descriptorEvent = asNostrEvent(escrow);
        const selection = evaluateEscrowEvent(descriptorEvent);
        if (!selection.ok || !escrow.service?.schema?.url) {
          throw new Error(selection.reason ?? 'Descriptor is not selectable');
        }

        let conn: EscrowConnection;
        if (selection.kind === 'legacy') {
          const endpoint = await resolveLegacySchemaEndpoint(escrow.service);
          conn = {
            pubkey: escrow.event.pubkey,
            d: escrow.d,
            escrowType: escrow.escrowType,
            endpoint,
            schemaType: escrow.service.schema.type,
            schemaUrl: escrow.service.schema.url,
            mode: 'legacy',
            contract: '',
            escrowPubkey: escrow.event.pubkey,
            requiredCapabilities: [],
            optionalCapabilities: [],
            networks: escrow.networks,
            descriptorEvent,
            connectedAt: Date.now(),
          };
        } else {
          if (!escrow.service.base_url || !escrow.service.required_capabilities) {
            throw new Error('Contract descriptor is missing base_url or required capabilities');
          }
          await validateEscrowSchema(escrow.service);
          const probe = new EscrowHttpClient({
            baseUrl: escrow.service.base_url,
            signer: user?.signer ?? null,
          });
          const live: InterfaceDocument = await probe.getInterface();
          assertInterfaceMatchesDescriptor(live, {
            base_url: escrow.service.base_url,
            required_capabilities: escrow.service.required_capabilities,
            optional_capabilities: escrow.service.optional_capabilities ?? [],
            networks: escrow.networks,
          });
          conn = {
            pubkey: escrow.event.pubkey,
            d: escrow.d,
            escrowType: escrow.escrowType,
            endpoint: escrow.service.base_url,
            schemaType: escrow.service.schema.type,
            schemaUrl: escrow.service.schema.url,
            mode: 'contract',
            contract: escrow.service.contract ?? '',
            escrowPubkey: live.escrow_pubkey,
            requiredCapabilities: escrow.service.required_capabilities,
            optionalCapabilities: escrow.service.optional_capabilities ?? [],
            networks: escrow.networks,
            descriptorEvent,
            connectedAt: Date.now(),
          };
        }
        setConnection(conn);
        toast({
          title: connection ? 'Switched escrow' : 'Connected to escrow',
          description: conn.endpoint,
        });
        return conn;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Escrow connection failed';
        toast({ title: 'Connection failed', description: msg, variant: 'destructive' });
        throw err;
      } finally {
        setIsConnecting(false);
      }
    },
    [connection, setConnection, toast, user],
  );

  const disconnect = useCallback(() => {
    setConnection(null);
    toast({ title: 'Disconnected from escrow' });
  }, [setConnection, toast]);

  const addConfiguredEvent = useCallback(
    (event: NostrEvent) => {
      const selection = evaluateEscrowEvent(event);
      if (!selection.ok) {
        throw new Error(selection.reason ?? 'Configured descriptor is not selectable');
      }
      setConfiguredEvents((prev) => {
        const next = prev.filter((e) => !(e.pubkey === event.pubkey && e.tags.find(([n]) => n === 'd')?.[1] === event.tags.find(([n]) => n === 'd')?.[1]));
        return [event, ...next];
      });
    },
    [setConfiguredEvents],
  );

  const requireClient = useCallback((): EscrowHttpClient => {
    const active = readConnection();
    if (isLegacyConnection(active)) {
      throw new Error('This operation requires a pontmore/escrow-http@1 escrow');
    }
    const activeClient = clientFor(active);
    if (!activeClient) throw new Error('Not connected to an escrow');
    if (!user) throw new Error('Not logged in');
    return activeClient;
  }, [clientFor, readConnection, user]);

  const requireLegacyClient = useCallback((): LegacyEscrowClient => {
    const active = readConnection();
    const activeClient = legacyClientFor(active);
    if (!activeClient) throw new Error('Not connected to a legacy escrow');
    if (!user) throw new Error('Not logged in');
    return activeClient;
  }, [legacyClientFor, readConnection, user]);

  const createQuote = useCallback(
    async (params: {
      amountSats: string;
      direction: 'fiat_to_btc' | 'btc_to_fiat';
      preferredNetwork?: string;
      termsDigest?: string;
    }) => {
      const connection = readConnection();
      if (!connection) throw new Error('Not connected to an escrow');
      if (isLegacyConnection(connection)) {
        throw new Error('Legacy escrows do not issue pontmore/escrow-http@1 quotes');
      }
      const caps = selectCapabilities(
        connection.requiredCapabilities ?? [],
        connection.optionalCapabilities ?? [],
        connection.networks ?? [],
        params.preferredNetwork,
      );
      const request: QuoteRequest = {
        profile: PONTMORE_SWAP_PROFILE,
        network: caps.network,
        amount: satAmount(params.amountSats),
        funding_capability: caps.funding,
        payout_capability: caps.payout,
        direction: params.direction,
        terms_digest: params.termsDigest,
      };
      const result = await requireClient().createQuote(request);
      await verifySignedQuote({
        envelope: result.envelope,
        request,
        escrowPubkey: connection.escrowPubkey ?? connection.pubkey,
      });
      const digest = await quoteCommitmentDigest(result.envelopeBytes);
      const stored: StoredQuote = {
        envelope: result.envelope,
        envelopeBytes: result.envelopeBytes,
        request,
        digest,
      };
      setQuotes((prev) => ({ ...prev, [digest]: stored }));
      return stored;
    },
    [readConnection, requireClient, setQuotes],
  );

  const rememberQuoteForCoordination = useCallback(
    (coordinationId: string, stored: StoredQuote) => {
      setQuotes((prev) => ({
        ...prev,
        [stored.digest]: { ...stored, coordinationHint: coordinationId },
        [coordinationId]: { ...stored, coordinationHint: coordinationId },
      }));
    },
    [setQuotes],
  );

  const bindCoordination = useCallback(
    async (root: NostrEvent, descriptorEvent?: NostrEvent) => {
      const descriptor = descriptorEvent ?? readConnection()?.descriptorEvent;
      if (!descriptor) throw new Error('Missing signed descriptor event');
      return requireClient().bindCoordination({ root, descriptor_event: descriptor });
    },
    [readConnection, requireClient],
  );

  const getCoordination = useCallback(
    async (coordinationId: string): Promise<CoordinationStatus> => {
      const active = readConnection();
      if (isLegacyConnection(active)) {
        const state = await requireLegacyClient().getCoordinationState(coordinationId);
        return {
          coordination_id: coordinationId,
          profile: typeof state.profile === 'string' ? state.profile : 'pontmore/swap@1',
          state: typeof state.state === 'string' ? state.state : 'bound',
          funding: state.state === 'active' ? 'secured' : 'unfunded',
          payout_set: false,
          terminal: state.terminal === true,
          forked: state.forked === true,
          escrow_pubkey: active?.escrowPubkey ?? active?.pubkey ?? '',
        };
      }
      return requireClient().getCoordination(coordinationId);
    },
    [readConnection, requireClient, requireLegacyClient],
  );

  const submitAction = useCallback(
    async (coordinationId: string, event: NostrEvent): Promise<CoordinationStatus> => {
      if (isLegacyConnection(readConnection())) {
        await requireLegacyClient().submitCoordinationAction(event);
        return getCoordination(coordinationId);
      }
      return requireClient().submitAction(coordinationId, event);
    },
    [getCoordination, readConnection, requireClient, requireLegacyClient],
  );

  const createEscrow = useCallback(
    (params: LegacyCreateEscrowRequest) => requireLegacyClient().createEscrow(params),
    [requireLegacyClient],
  );

  const getLegacyFundingInstructions = useCallback(
    (escrowId: string) => requireLegacyClient().getFundingInstructions(escrowId),
    [requireLegacyClient],
  );

  const getFundStatus = useCallback(
    (escrowId: string) => requireLegacyClient().getFundStatus(escrowId),
    [requireLegacyClient],
  );

  const submitCoordinationRoot = useCallback(
    (event: NostrEvent) => requireLegacyClient().submitCoordinationRoot(event),
    [requireLegacyClient],
  );

  const getFundingInstructions = useCallback(
    (coordinationId: string): Promise<FundingInstructions> =>
      requireClient().getFundingInstructions(coordinationId),
    [requireClient],
  );

  const submitFunding = useCallback(
    (coordinationId: string, capability: string, material: Record<string, unknown>) =>
      requireClient().submitFunding(coordinationId, { capability, material }),
    [requireClient],
  );

  const putPayout = useCallback(
    (coordinationId: string, payout: PayoutTargetRequest) => requireClient().putPayout(coordinationId, payout),
    [requireClient],
  );

  const getQuote = useCallback(
    (digest: string) => requireClient().getQuote(digest),
    [requireClient],
  );

  const putRefundTarget = useCallback(
    async (coordinationId: string, refundTarget: RefundTargetRequest) => {
      try {
        await requireClient().putRefundTarget(coordinationId, refundTarget);
        return { used: 'refund-target' as const };
      } catch (err) {
        if (!isMissingContractOperation(err)) throw err;
        // Older contract drafts used PUT payout for every destination.
        await requireClient().putPayout(coordinationId, refundTarget);
        return { used: 'payout-fallback' as const };
      }
    },
    [requireClient],
  );

  const verifyQuoteBeforeAccept = useCallback(
    async (
      coord: PontmoreCoordination,
      messages?: Array<{ payload: { type: string; data: string } }>,
    ) => {
      if (!coord.commitments?.quote) return;
      const active = readConnection();
      if (!active || isLegacyConnection(active)) return;
      await resolveAndVerifyAcceptedQuote({
        coord,
        escrowPubkey: active.escrowPubkey ?? active.pubkey,
        advertisedCapabilities: [
          ...(active.requiredCapabilities ?? []),
          ...(active.optionalCapabilities ?? []),
        ],
        fetchQuote: (digestHex) => requireClient().getQuote(digestHex),
        nip17EnvelopeBytes: nip17QuoteEnvelope(messages),
      });
    },
    [readConnection, requireClient],
  );

  const getRecovery = useCallback(
    (coordinationId: string): Promise<RecoveryResponse> => requireClient().getRecovery(coordinationId),
    [requireClient],
  );

  return {
    connection,
    isConnected,
    isConnecting,
    endpoint: connection?.endpoint ?? null,
    connect,
    disconnect,
    configuredEvents,
    envConfiguredEvents,
    addConfiguredEvent,
    quotes,
    createQuote,
    rememberQuoteForCoordination,
    bindCoordination,
    getCoordination,
    submitAction,
    getFundingInstructions,
    submitFunding,
    putPayout,
    putRefundTarget,
    getQuote,
    verifyQuoteBeforeAccept,
    getRecovery,
    createEscrow,
    getLegacyFundingInstructions,
    getFundStatus,
    submitCoordinationRoot,
    isLegacy: isLegacyConnection(connection),
  };
}
