import { t } from '@lingui/core/macro';
import { useGeoConfig } from './useGeoConfig';

/**
 * How restriction copy names the user's location, to drop into a sentence
 * ("Supplying isn't available in {jurisdiction}"). Undefined when the lookup
 * resolved no country: products are closed as a precaution then, so the copy has
 * to say that, not that they aren't available where the user is.
 */
export function useJurisdictionLabel(): string | undefined {
  const { config, isRegionVerified } = useGeoConfig();
  const countryCode = config?.countryCode;

  return isRegionVerified && countryCode ? t`your jurisdiction (identified as ${countryCode})` : undefined;
}
