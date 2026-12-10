import { Trans } from '@lingui/react/macro';
import { PENDLE_DASHBOARD_URL } from '@/hooks';
import { cn } from '@/lib/cn';
import { Button, type ButtonProps } from '@/components/ui/button';
import { LinkExternal } from '@/modules/icons';

type ClaimOnPendleButtonProps = {
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  className?: string;
  testId?: string;
};

/**
 * Link out to Pendle's dashboard, where boost rewards are claimed for now
 * (APP-717). Stands where the other products have a "Claim" button, but it
 * opens a new tab and sends no transaction.
 */
export function ClaimOnPendleButton({
  variant = 'secondary',
  size = 'l',
  className,
  testId
}: ClaimOnPendleButtonProps) {
  return (
    <Button asChild variant={variant} size={size} className={className}>
      <a href={PENDLE_DASHBOARD_URL} target="_blank" rel="noreferrer" data-testid={testId}>
        <span>
          <Trans>Claim on Pendle</Trans>
        </span>
        {/* Wrapped so the button recipe's edge-icon inset (svg:last-child -mr-2)
            doesn't apply: next to a text-only button, the label has to sit
            centred. A small glyph marks it as a link out, quiet on the
            secondary button and in the label's own colour elsewhere. */}
        <span className={cn('flex shrink-0', variant === 'secondary' && 'text-fgSecondary')}>
          <LinkExternal boxSize={12} />
        </span>
      </a>
    </Button>
  );
}
