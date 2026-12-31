import { useState } from 'react';
import { Coins, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/useToast';
import {
  cashuBalance,
  checkMintQuotePaid,
  createMintInvoice,
  loadOrCreateCashuKeypair,
  mintFromPaidQuote,
  receiveCashuToken,
} from '@/lib/cashuWallet';

export function CashuWalletPanel() {
  const { toast } = useToast();
  const keys = loadOrCreateCashuKeypair();
  const [balance, setBalance] = useState(() => cashuBalance());
  const [token, setToken] = useState('');
  const [mintUrl, setMintUrl] = useState('');
  const [mintAmount, setMintAmount] = useState('1000');
  const [invoice, setInvoice] = useState<string | null>(null);
  const [quote, setQuote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => setBalance(cashuBalance());

  const handleReceive = async () => {
    setBusy(true);
    try {
      await receiveCashuToken(token.trim(), keys.privkey);
      setToken('');
      refresh();
      toast({ title: 'Cashu token received' });
    } catch (err) {
      toast({
        title: 'Could not receive token',
        description: err instanceof Error ? err.message : 'Receive failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleMint = async () => {
    setBusy(true);
    try {
      const amount = parseInt(mintAmount, 10);
      const created = await createMintInvoice(mintUrl.trim(), amount);
      setQuote(created.quote);
      setInvoice(created.invoice);
      toast({ title: 'Mint invoice created', description: 'Pay the Lightning invoice, then claim the tokens.' });
    } catch (err) {
      toast({
        title: 'Mint quote failed',
        description: err instanceof Error ? err.message : 'Mint failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async () => {
    if (!quote) return;
    setBusy(true);
    try {
      const paid = await checkMintQuotePaid(mintUrl.trim(), quote);
      if (!paid) {
        toast({ title: 'Invoice not paid yet', variant: 'destructive' });
        return;
      }
      await mintFromPaidQuote(mintUrl.trim(), parseInt(mintAmount, 10), quote);
      setInvoice(null);
      setQuote(null);
      refresh();
      toast({ title: 'Cashu tokens minted' });
    } catch (err) {
      toast({
        title: 'Mint claim failed',
        description: err instanceof Error ? err.message : 'Claim failed',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Coins className="h-5 w-5" /> Cashu wallet
        </CardTitle>
        <CardDescription>
          Minimal wallet used to fund Cashu escrow and receive P2PK payouts or refunds.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg bg-muted/40 p-3 text-sm">
          <p>Balance: <strong>{balance} sat</strong></p>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">P2PK pubkey: {keys.pubkey}</p>
        </div>

        <div>
          <Label htmlFor="cashu-token">Receive Cashu token</Label>
          <Textarea
            id="cashu-token"
            className="mt-1.5 font-mono text-xs"
            rows={3}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="cashuA… or cashuB…"
          />
          <Button className="mt-2" size="sm" onClick={handleReceive} disabled={busy || !token.trim()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Receive token
          </Button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="mint-url">Mint URL</Label>
            <Input
              id="mint-url"
              className="mt-1.5 font-mono text-sm"
              value={mintUrl}
              onChange={(e) => setMintUrl(e.target.value)}
              placeholder="https://mint.example"
            />
          </div>
          <div>
            <Label htmlFor="mint-amount">Mint amount (sat)</Label>
            <Input
              id="mint-amount"
              className="mt-1.5"
              value={mintAmount}
              onChange={(e) => setMintAmount(e.target.value)}
            />
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={handleMint} disabled={busy || !mintUrl.trim()}>
          Create mint invoice
        </Button>
        {invoice && (
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">Pay this Lightning invoice, then claim tokens.</p>
            <code className="block break-all text-xs">{invoice}</code>
            <Button size="sm" onClick={handleClaim} disabled={busy}>Claim minted tokens</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
