import { msg } from '@lingui/core/macro';
import type { I18n } from '@lingui/core';
import { StUsdsSelectionReason, StUsdsBlockedReason, type StUsdsProviderSelectionResult } from '@/hooks';
import { createNumberFormatter, formatBigInt } from '@/utils';
import type { StUsdsLaunchFlow } from '../hooks/useStUsdsLaunch';

// Premium thresholds for color changes (percent) — carried over from the
// retired StUSDSWidget so the routing copy behaves identically. The price
// acknowledgement checkbox uses the same scale.
const STUSDS_PREMIUM_WARNING_THRESHOLD = 2; // Yellow warning above 2%
const STUSDS_PREMIUM_HIGH_THRESHOLD = 10; // Red/high premium above 10%

/** Text colour for a premium over the protocol price (percent); undefined below the warning threshold. */
export const premiumToneClass = (premiumPercent: number): string | undefined =>
  premiumPercent > STUSDS_PREMIUM_HIGH_THRESHOLD
    ? 'text-statusError'
    : premiumPercent > STUSDS_PREMIUM_WARNING_THRESHOLD
      ? 'text-statusWarning'
      : undefined;

// Premium thresholds (basis points)
// A Curve route this much (or more) worse than the protocol price needs the
// user's explicit acceptance (APP-719: down from 2%).
export const MAX_PREMIUM_BPS_WITHOUT_ACKNOWLEDGEMENT = 50; // 0.5%
// How far the price may drift past what the user accepted before they are asked again.
export const PRICE_ACKNOWLEDGEMENT_TOLERANCE_BPS = 10; // 0.1%

/**
 * Whether the native quote carries a rate to measure a Curve route against.
 * Without one (the preview read failed) the rate difference is meaningless:
 * it reads as Curve being far better, whatever the pool price is.
 */
export const hasProtocolPrice = (providerSelection: StUsdsProviderSelectionResult): boolean =>
  (providerSelection.nativeProvider?.quote?.rateInfo.effectiveRate ?? 0n) > 0n;

/**
 * How far the Curve price is from the protocol price, in percent; negative when
 * Curve is worse. `rateDifferencePercent` compares what the user receives, which on
 * a withdraw (USDS per stUSDS) is the price difference itself. On a supply it is
 * stUSDS per USDS, so 20% fewer stUSDS means each one costs 1 / 0.8 - 1 = 25% more.
 */
export const priceDifferencePercent = (rateDifferencePercent: number, flow: StUsdsLaunchFlow): number =>
  flow === 'supply' && rateDifferencePercent < 0 && rateDifferencePercent > -100
    ? (rateDifferencePercent * 100) / (100 + rateDifferencePercent)
    : rateDifferencePercent;

/**
 * Whether Curve could not quote the amount (typically more than the pool holds).
 * Its failed quote is a zero-rate placeholder, which would otherwise read as a
 * route 100% off the protocol price.
 */
export const curveQuoteFailed = (providerSelection: StUsdsProviderSelectionResult): boolean =>
  providerSelection.curveProvider?.quote?.isValid === false;

/**
 * The user-facing explanation of why a transaction is routed through Curve (or
 * why no route is available) — moved verbatim from the retired StUSDSWidget's
 * `getProviderMessage`.
 */
export function getProviderMessage(
  selectionReason: StUsdsSelectionReason,
  rateDifferencePercent: number,
  flow: StUsdsLaunchFlow,
  nativeBlockedReason: StUsdsBlockedReason | undefined,
  nativeMaxAmount: bigint | undefined,
  i18n: I18n
): string {
  // Plain fixed-2 text: the copy carries its own sign and prose, so no "<" clamp.
  const rateText = createNumberFormatter({ minDecimals: 2, maxDecimals: 2 }).format(
    Math.abs(rateDifferencePercent)
  );
  switch (selectionReason) {
    //all blocked - this should only happen if the curve pool is unusable and native is blocked
    case StUsdsSelectionReason.ALL_BLOCKED:
      return i18n._(msg`Both native and Curve routes are temporarily unavailable`);

    //curve better rate
    case StUsdsSelectionReason.CURVE_BETTER_RATE: {
      return `${i18n._(msg`Routing through Curve for a better rate`)} (+${rateText}%)`;
    }

    //curve only available
    case StUsdsSelectionReason.CURVE_ONLY_AVAILABLE:
      switch (nativeBlockedReason) {
        // Fully exhausted - no native capacity at all
        case StUsdsBlockedReason.SUPPLY_CAPACITY_REACHED: {
          if (rateDifferencePercent < 0) {
            return i18n._(
              msg`Protocol supply capacity is reached. Showing supply via Curve pool, which is currently ${rateText}% above the protocol price.`
            );
          } else if (rateDifferencePercent > 0) {
            return `${i18n._(msg`Routing through Curve for a better rate`)} (+${rateText}%)`;
          } else {
            return i18n._(msg`Routing through Curve, as the supply capacity is reached`);
          }
        }

        // Amount exceeds capacity - user could reduce amount
        case StUsdsBlockedReason.AMOUNT_EXCEEDS_SUPPLY_CAPACITY: {
          if (rateDifferencePercent > 0) {
            return `${i18n._(msg`Routing through Curve for a better rate`)} (+${rateText}%)`;
          }
          // No native rate to compare (its quote failed): there is no premium to name.
          if (rateDifferencePercent === 0) {
            return i18n._(msg`Routing through Curve, as the supply capacity is reached`);
          }
          if (nativeMaxAmount === undefined) {
            return i18n._(
              msg`Protocol supply capacity is reached. Showing supply via Curve pool, which is currently ${rateText}% above the protocol price.`
            );
          }
          const maxAmountText = formatBigInt(nativeMaxAmount, { compact: true });
          return i18n._(
            msg`Showing supply via Curve pool, which is currently ${rateText}% above the protocol price. Avoid this by supplying ${maxAmountText} USDS (the remaining native capacity) or less.`
          );
        }

        // Fully exhausted - no native liquidity at all
        case StUsdsBlockedReason.LIQUIDITY_EXHAUSTED: {
          if (rateDifferencePercent < 0) {
            return i18n._(
              msg`Protocol liquidity is exhausted. Showing withdrawal via Curve pool, which is currently ${rateText}% below the protocol price.`
            );
          } else if (rateDifferencePercent > 0) {
            return `${i18n._(msg`Routing through Curve for a better rate`)} (+${rateText}%)`;
          } else {
            return i18n._(msg`Routing through Curve, as the liquidity is exhausted`);
          }
        }

        // Amount exceeds liquidity - user could reduce amount
        case StUsdsBlockedReason.AMOUNT_EXCEEDS_LIQUIDITY: {
          if (rateDifferencePercent > 0) {
            return `${i18n._(msg`Routing through Curve for a better rate`)} (+${rateText}%)`;
          }
          // No native rate to compare (its quote failed): there is no premium to name.
          if (rateDifferencePercent === 0) {
            return i18n._(msg`Routing through Curve, as the liquidity is exhausted`);
          }
          if (nativeMaxAmount === undefined) {
            return i18n._(
              msg`Protocol liquidity is exhausted. Showing withdrawal via Curve pool, which is currently ${rateText}% below the protocol price.`
            );
          }
          const maxAmountText = formatBigInt(nativeMaxAmount, { compact: true });
          return i18n._(
            msg`Showing withdrawal via Curve pool, which is currently ${rateText}% below the protocol price. Avoid this by withdrawing ${maxAmountText} USDS (the available native liquidity) or less.`
          );
        }

        // No blocked reason: native isn't closed, it just can't take this amount
        // (above the user's native max) or couldn't quote it. Say what the route
        // costs when there's a rate to compare.
        default:
          if (rateDifferencePercent < 0) {
            return flow === 'supply'
              ? i18n._(
                  msg`Showing supply via Curve pool, which is currently ${rateText}% above the protocol price.`
                )
              : i18n._(
                  msg`Showing withdrawal via Curve pool, which is currently ${rateText}% below the protocol price.`
                );
          }
          if (rateDifferencePercent > 0) {
            return `${i18n._(msg`Routing through Curve for a better rate`)} (+${rateText}%)`;
          }
          return flow === 'supply'
            ? i18n._(msg`Routing through Curve - native supply unavailable`)
            : i18n._(msg`Routing through Curve - native withdrawals unavailable`);
      }

    // These cases should never occur because the provider notice doesn't render when native is selected
    case StUsdsSelectionReason.NATIVE_ONLY_AVAILABLE:
    case StUsdsSelectionReason.NATIVE_BETTER_RATE:
    case StUsdsSelectionReason.NATIVE_DEFAULT:
      throw new Error(`Unexpected selection reason for provider message: ${selectionReason}`);
  }
}
