import { t } from '@lingui/core/macro';
import { useGeoConfig } from './useGeoConfig';

/**
 * How restriction copy names the user's location, to drop into a sentence
 * ("Supplying isn't available in {jurisdiction}"). Names the country only when
 * the lookup resolved one, so the copy never claims a region we don't know.
 */
export function useJurisdictionLabel(): string {
  const { config, isRegionVerified } = useGeoConfig();
  const countryCode = config?.countryCode;

  return isRegionVerified && countryCode
    ? t`your jurisdiction (identified as ${countryCode})`
    : t`your jurisdiction`;
}
