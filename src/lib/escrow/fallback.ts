/**
 * Detect contract operations that an escrow has not implemented yet.
 * Used to fall back to PUT payout for refunds and to the NIP-17 quote envelope.
 */

import { EscrowHttpError } from '@/lib/escrow/contract';

export function isMissingContractOperation(err: unknown): boolean {
  if (err instanceof EscrowHttpError) {
    if (err.httpStatus === 404 || err.httpStatus === 405 || err.httpStatus === 501) return true;
    if (err.code === 'not_found' || err.code === 'unsupported_capability') return true;
    return false;
  }
  if (err instanceof Error) {
    return /HTTP 404|HTTP 405|HTTP 501|not found|unsupported/i.test(err.message);
  }
  return false;
}
