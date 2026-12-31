/**
 * Minimal Cashu wallet for pontmore/escrow-http@1 funding and payouts.
 *
 * Supports receiving tokens, minting from Lightning, NUT-11 P2PK locks for
 * escrow funding, and receiving P2PK-locked payout or refund tokens.
 */

import {
  P2PKBuilder,
  Wallet,
  getDecodedToken,
  getEncodedToken,
  type Proof,
} from '@cashu/cashu-ts';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sanitizeUrl } from '@/lib/sanitizeUrl';
import { isCashuP2pkPubkey } from '@/lib/escrow/contract';

const PROOFS_KEY = 'pontpay-cashu-proofs';
const KEY_KEY = 'pontpay-cashu-key';

export interface CashuKeypair {
  privkey: string;
  pubkey: string;
}

export interface CashuProofStore {
  [mintUrl: string]: Proof[];
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomPrivkey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function loadOrCreateCashuKeypair(): CashuKeypair {
  try {
    const raw = localStorage.getItem(KEY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as CashuKeypair;
      if (parsed.privkey && parsed.pubkey) return parsed;
    }
  } catch {
    // generate a fresh key
  }
  const privkey = randomPrivkey();
  const pubkey = bytesToHex(schnorr.getPublicKey(hexToBytes(privkey)));
  const pair = { privkey, pubkey };
  localStorage.setItem(KEY_KEY, JSON.stringify(pair));
  return pair;
}

export function loadProofStore(): CashuProofStore {
  try {
    const raw = localStorage.getItem(PROOFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as CashuProofStore;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveProofStore(store: CashuProofStore): void {
  localStorage.setItem(PROOFS_KEY, JSON.stringify(store));
}

export function cashuBalance(store: CashuProofStore = loadProofStore()): number {
  return Object.values(store).reduce(
    (sum, proofs) => sum + proofs.reduce((inner, proof) => inner + Number(proof.amount), 0),
    0,
  );
}

export function mintBalance(mintUrl: string, store: CashuProofStore = loadProofStore()): number {
  return (store[mintUrl] ?? []).reduce((sum, proof) => sum + Number(proof.amount), 0);
}

async function walletFor(mintUrl: string): Promise<Wallet> {
  const safe = sanitizeUrl(mintUrl);
  if (!safe) throw new Error('Cashu mint URL must use https://');
  const wallet = new Wallet(safe);
  await wallet.loadMint();
  return wallet;
}

function proofsFor(mintUrl: string): Proof[] {
  return loadProofStore()[mintUrl] ?? [];
}

function replaceProofs(mintUrl: string, proofs: Proof[]): void {
  const store = loadProofStore();
  store[mintUrl] = proofs;
  saveProofStore(store);
}

export async function receiveCashuToken(token: string, privkey?: string): Promise<Proof[]> {
  const decoded = getDecodedToken(token, []);
  const mintUrl = decoded.mint;
  const wallet = await walletFor(mintUrl);
  const received = await wallet.receive(token, privkey ? { privkey } : undefined);
  replaceProofs(mintUrl, [...proofsFor(mintUrl), ...received]);
  return received;
}

export async function createMintInvoice(
  mintUrl: string,
  amount: number,
): Promise<{ quote: string; invoice: string }> {
  const wallet = await walletFor(mintUrl);
  const quote = await wallet.createMintQuoteBolt11(amount);
  return { quote: quote.quote, invoice: quote.request };
}

export async function mintFromPaidQuote(
  mintUrl: string,
  amount: number,
  quote: string,
): Promise<Proof[]> {
  const wallet = await walletFor(mintUrl);
  const proofs = await wallet.mintProofsBolt11(amount, quote);
  replaceProofs(mintUrl, [...proofsFor(mintUrl), ...proofs]);
  return proofs;
}

export async function checkMintQuotePaid(mintUrl: string, quote: string): Promise<boolean> {
  const wallet = await walletFor(mintUrl);
  const status = await wallet.checkMintQuoteBolt11(quote);
  return status.state === 'PAID' || status.state === 'ISSUED';
}

/**
 * Lock `amount` sats to the escrow operator key with NUT-11 refund + locktime
 * and return an encoded Cashu token for POST .../funding.
 */
export async function createLockedFundingToken(opts: {
  mintUrl: string;
  amount: number;
  operatorPubkey: string;
  refundPubkey: string;
  locktime: number;
}): Promise<string> {
  if (!isCashuP2pkPubkey(opts.operatorPubkey) || !isCashuP2pkPubkey(opts.refundPubkey)) {
    throw new Error('Cashu P2PK keys must be 64-hex x-only or 66-hex compressed');
  }
  const wallet = await walletFor(opts.mintUrl);
  const proofs = proofsFor(opts.mintUrl);
  const total = proofs.reduce((sum, proof) => sum + Number(proof.amount), 0);
  if (total < opts.amount) {
    throw new Error(`Cashu balance at this mint is ${total} sat; need ${opts.amount} sat`);
  }

  const p2pk = new P2PKBuilder()
    .addLockPubkey(opts.operatorPubkey)
    .addRefundPubkey(opts.refundPubkey)
    .lockUntil(opts.locktime)
    .toOptions();

  const { keep, send } = await wallet.ops.send(opts.amount, proofs).asP2PK(p2pk).run();
  replaceProofs(opts.mintUrl, keep);
  return getEncodedToken({ mint: opts.mintUrl, proofs: send });
}

export async function receiveRecoveryToken(token: string): Promise<Proof[]> {
  const keys = loadOrCreateCashuKeypair();
  try {
    return await receiveCashuToken(token, keys.privkey);
  } catch {
    return await receiveCashuToken(token);
  }
}

export function exportCashuToken(mintUrl: string): string | null {
  const proofs = proofsFor(mintUrl);
  if (proofs.length === 0) return null;
  return getEncodedToken({ mint: mintUrl, proofs });
}
