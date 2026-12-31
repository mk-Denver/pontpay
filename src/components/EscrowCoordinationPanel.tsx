/**
 * Capability-dispatched funding, payout, and recovery for a bound coordination.
 * The panel never branches on escrow_type or provider-specific operation names.
 */

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/useToast';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useEscrowConnection } from '@/hooks/useEscrowConnection';
import {
  FUNDING_BOLT11,
  FUNDING_CASHU_P2PK,
  PAYOUT_BOLT11,
  PAYOUT_CASHU_P2PK,
  PAYOUT_LIGHTNING_ADDRESS,
  type FundingInstructions,
} from '@/lib/escrow/contract';
import {
  createLockedFundingToken,
  loadOrCreateCashuKeypair,
  receiveRecoveryToken,
} from '@/lib/cashuWallet';
import { isBitcoinProvider, isBitcoinRecipient } from '@/lib/escrow/roles';
import type { PontmoreCoordination } from '@/lib/pontmore';

export function EscrowCoordinationPanel({ coord }: { coord: PontmoreCoordination }) {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  const {
    isConnected,
    getCoordination,
    getFundingInstructions,
    submitFunding,
    putPayout,
    putRefundTarget,
    getRecovery,
    connection,
    isLegacy,
  } = useEscrowConnection();

  const myPubkey = user?.pubkey ?? '';
  const [instructions, setInstructions] = useState<FundingInstructions | null>(null);
  const [busy, setBusy] = useState(false);
  const [payoutAddress, setPayoutAddress] = useState('');
  const [payoutInvoice, setPayoutInvoice] = useState('');
  const [refundAddress, setRefundAddress] = useState('');
  const [refundSet, setRefundSet] = useState(false);
  const [copied, setCopied] = useState(false);
  const [recoveryNote, setRecoveryNote] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ['escrow-status', coord.coordinationId, connection?.endpoint ?? ''],
    queryFn: () => getCoordination(coord.coordinationId),
    enabled: isConnected && !isLegacy,
    refetchInterval: 8000,
    retry: false,
  });
  const status = statusQuery.data ?? null;

  const refresh = async () => {
    await statusQuery.refetch();
  };

  if (!isConnected || !connection) {
    return (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-700">
        Connect an escrow to fund, pay out, or recover this coordination.
      </div>
    );
  }

  if (isLegacy) {
    return (
      <div className="rounded-lg border p-3 text-sm text-muted-foreground">
        This coordination uses a legacy schema-only escrow. Continue with the coordination actions; funding follows the previous escrow HTTP flow.
      </div>
    );
  }

  const canFund = isBitcoinProvider(coord, myPubkey) && ['accepted', 'secured'].includes(coord.state);
  const canSetRefundTarget = isBitcoinProvider(coord, myPubkey)
    && ['accepted', 'secured'].includes(coord.state)
    && !refundSet;
  const canPayout = isBitcoinRecipient(coord, myPubkey) && !status?.payout_set;
  const canRecover = isBitcoinProvider(coord, myPubkey)
    && ['refund_authorized', 'refunded', 'cancelled'].includes(coord.state);

  const advertisedCapabilities = [
    ...(connection.requiredCapabilities ?? []),
    ...(connection.optionalCapabilities ?? []),
  ];

  const buildRefundTarget = (): { capability: string; target: Record<string, unknown> } => {
    if (advertisedCapabilities.includes(PAYOUT_CASHU_P2PK)
      && (connection.requiredCapabilities ?? []).includes(FUNDING_CASHU_P2PK)) {
      const keys = loadOrCreateCashuKeypair();
      return { capability: PAYOUT_CASHU_P2PK, target: { pubkey: keys.pubkey } };
    }
    if (refundAddress && advertisedCapabilities.includes(PAYOUT_LIGHTNING_ADDRESS)) {
      return { capability: PAYOUT_LIGHTNING_ADDRESS, target: { address: refundAddress } };
    }
    if (advertisedCapabilities.includes(PAYOUT_CASHU_P2PK)) {
      const keys = loadOrCreateCashuKeypair();
      return { capability: PAYOUT_CASHU_P2PK, target: { pubkey: keys.pubkey } };
    }
    throw new Error('Enter a Lightning Address for the refund destination');
  };

  const handleBind = async () => {
    setBusy(true);
    try {
      // Root event is reconstructed by callers that still have it; bind uses status if already bound.
      await refresh();
      toast({ title: 'Escrow status refreshed' });
    } catch (err) {
      toast({
        title: 'Could not refresh escrow status',
        description: err instanceof Error ? err.message : 'Refresh failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSetRefundTarget = async () => {
    setBusy(true);
    try {
      const result = await putRefundTarget(coord.coordinationId, buildRefundTarget());
      setRefundSet(true);
      toast({
        title: result.used === 'payout-fallback'
          ? 'Refund destination set via payout fallback'
          : 'Refund target set',
      });
    } catch (err) {
      toast({
        title: 'Could not set refund target',
        description: err instanceof Error ? err.message : 'Refund target failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLoadFunding = async () => {
    setBusy(true);
    try {
      if (isBitcoinProvider(coord, myPubkey) && !refundSet) {
        try {
          await putRefundTarget(coord.coordinationId, buildRefundTarget());
          setRefundSet(true);
        } catch (err) {
          // Cashu instructions require a refund target; Lightning may proceed without one.
          if ((connection.requiredCapabilities ?? []).includes(FUNDING_CASHU_P2PK)) {
            throw err;
          }
        }
      }
      const env = await getFundingInstructions(coord.coordinationId);
      setInstructions(env);
    } catch (err) {
      toast({
        title: 'Funding instructions unavailable',
        description: err instanceof Error ? err.message : 'Request failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCashuFund = async () => {
    if (!instructions || instructions.capability !== FUNDING_CASHU_P2PK) return;
    const instruction = instructions.instruction;
    const mintUrl = typeof instruction.mint_url === 'string' ? instruction.mint_url : '';
    const operatorPubkey = typeof instruction.operator_pubkey === 'string' ? instruction.operator_pubkey : '';
    const refundPubkey = typeof instruction.refund_pubkey === 'string' ? instruction.refund_pubkey : '';
    const locktime = typeof instruction.locktime === 'number' ? instruction.locktime : 0;
    setBusy(true);
    try {
      const token = await createLockedFundingToken({
        mintUrl,
        amount: parseInt(instructions.amount.value, 10),
        operatorPubkey,
        refundPubkey,
        locktime,
      });
      await submitFunding(coord.coordinationId, FUNDING_CASHU_P2PK, { token });
      toast({ title: 'Cashu funding submitted' });
      await refresh();
    } catch (err) {
      toast({
        title: 'Cashu funding failed',
        description: err instanceof Error ? err.message : 'Funding failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePayout = async () => {
    setBusy(true);
    try {
      const required = connection.requiredCapabilities ?? [];
      const optional = connection.optionalCapabilities ?? [];
      const advertised = [...required, ...optional];
      if (advertised.includes(PAYOUT_CASHU_P2PK) && required.includes(PAYOUT_CASHU_P2PK)) {
        const keys = loadOrCreateCashuKeypair();
        await putPayout(coord.coordinationId, {
          capability: PAYOUT_CASHU_P2PK,
          target: { pubkey: keys.pubkey },
        });
      } else if (payoutAddress && advertised.includes(PAYOUT_LIGHTNING_ADDRESS)) {
        await putPayout(coord.coordinationId, {
          capability: PAYOUT_LIGHTNING_ADDRESS,
          target: { address: payoutAddress },
        });
      } else if (payoutInvoice && advertised.includes(PAYOUT_BOLT11)) {
        await putPayout(coord.coordinationId, {
          capability: PAYOUT_BOLT11,
          target: { invoice: payoutInvoice },
        });
      } else if (advertised.includes(PAYOUT_CASHU_P2PK)) {
        const keys = loadOrCreateCashuKeypair();
        await putPayout(coord.coordinationId, {
          capability: PAYOUT_CASHU_P2PK,
          target: { pubkey: keys.pubkey },
        });
      } else {
        throw new Error('Enter a Lightning Address or BOLT11 invoice for payout');
      }
      toast({ title: 'Payout target set' });
      await refresh();
    } catch (err) {
      toast({
        title: 'Could not set payout target',
        description: err instanceof Error ? err.message : 'Payout failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRecovery = async () => {
    setBusy(true);
    try {
      const recovery = await getRecovery(coord.coordinationId);
      if (recovery.status === 'delivered') {
        setRecoveryNote('Refund already delivered by the escrow.');
      } else if (recovery.status === 'pending') {
        setRecoveryNote('Recovery material is not available yet.');
      } else if (recovery.material && typeof recovery.material.token === 'string') {
        await receiveRecoveryToken(recovery.material.token);
        setRecoveryNote('Refund token received into the Cashu wallet.');
      } else {
        setRecoveryNote(`Recovery status: ${recovery.status}`);
      }
    } catch (err) {
      toast({
        title: 'Recovery failed',
        description: err instanceof Error ? err.message : 'Recovery failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const invoice = instructions?.capability === FUNDING_BOLT11 && typeof instructions.instruction.invoice === 'string'
    ? instructions.instruction.invoice
    : null;

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">Escrow contract</p>
        <Badge variant="outline" className="text-xs">{connection.contract}</Badge>
        {status && <Badge variant="secondary" className="text-xs">funding: {status.funding}</Badge>}
        {status?.payout_set && <Badge variant="secondary" className="text-xs">payout set</Badge>}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={handleBind} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Refresh escrow status
        </Button>
        {canFund && (
          <Button size="sm" onClick={handleLoadFunding} disabled={busy}>
            Get funding instructions
          </Button>
        )}
      </div>

      {canSetRefundTarget && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Refund destination</p>
          <p className="text-xs text-muted-foreground">
            The Bitcoin provider sets this before Cashu funding instructions are issued.
          </p>
          {advertisedCapabilities.includes(PAYOUT_LIGHTNING_ADDRESS)
            && !(connection.requiredCapabilities ?? []).includes(FUNDING_CASHU_P2PK) ? (
            <div>
              <Label htmlFor={`refund-${coord.coordinationId}`}>Refund Lightning Address</Label>
              <Input
                id={`refund-${coord.coordinationId}`}
                className="mt-1 font-mono text-sm"
                value={refundAddress}
                onChange={(e) => setRefundAddress(e.target.value)}
                placeholder="you@wallet.example"
              />
            </div>
          ) : null}
          <Button size="sm" variant="outline" onClick={handleSetRefundTarget} disabled={busy}>
            Set refund target
          </Button>
        </div>
      )}

      {invoice && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Pay this BOLT11 invoice to fund the escrow. The service observes payment.</p>
          <code className="block break-all rounded bg-muted/40 p-2 text-xs">{invoice}</code>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(invoice);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            Copy invoice
          </Button>
        </div>
      )}

      {instructions?.capability === FUNDING_CASHU_P2PK && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Lock Cashu tokens to the operator key (NUT-11) and submit the token to the escrow.
          </p>
          <Button size="sm" onClick={handleCashuFund} disabled={busy}>
            Lock and submit Cashu funding
          </Button>
        </div>
      )}

      {canPayout && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Settlement payout target</p>
          {(connection.requiredCapabilities ?? []).includes(PAYOUT_LIGHTNING_ADDRESS)
            || (connection.optionalCapabilities ?? []).includes(PAYOUT_LIGHTNING_ADDRESS) ? (
            <div>
              <Label htmlFor={`lnaddr-${coord.coordinationId}`}>Lightning Address</Label>
              <Input
                id={`lnaddr-${coord.coordinationId}`}
                className="mt-1 font-mono text-sm"
                value={payoutAddress}
                onChange={(e) => setPayoutAddress(e.target.value)}
                placeholder="you@wallet.example"
              />
            </div>
          ) : null}
          {(connection.optionalCapabilities ?? []).includes(PAYOUT_BOLT11)
            || (connection.requiredCapabilities ?? []).includes(PAYOUT_BOLT11) ? (
            <div>
              <Label htmlFor={`bolt11-${coord.coordinationId}`}>BOLT11 payout invoice</Label>
              <Input
                id={`bolt11-${coord.coordinationId}`}
                className="mt-1 font-mono text-sm"
                value={payoutInvoice}
                onChange={(e) => setPayoutInvoice(e.target.value)}
              />
            </div>
          ) : null}
          <Button size="sm" onClick={handlePayout} disabled={busy}>Set payout target</Button>
        </div>
      )}

      {canRecover && (
        <div className="space-y-2">
          <Button size="sm" variant="outline" onClick={handleRecovery} disabled={busy}>
            Pick up recovery material
          </Button>
          {recoveryNote && <p className="text-xs text-muted-foreground">{recoveryNote}</p>}
        </div>
      )}
    </div>
  );
}
