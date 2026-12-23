import { BaseError, InsufficientFundsError } from 'viem';

/**
 * The node refused the call or send because the sender can't pay its value and gas.
 * viem recognises the node's wording and rewrites it into its own `InsufficientFundsError`,
 * whose message no longer says "insufficient funds" — so match the type, not the text.
 */
export function isInsufficientFunds(error: unknown): boolean {
  return error instanceof BaseError && error.walk(e => e instanceof InsufficientFundsError) !== null;
}
