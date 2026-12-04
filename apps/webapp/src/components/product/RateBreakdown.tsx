import { ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { cn } from '@/lib/cn';
import { ResponsiveTooltip } from '@/components/ui/tooltip';
import { StarsFilled } from '@/modules/icons';

/** One contributing line of a rate breakdown, under the net rate. */
export type RateBreakdownRow = {
  key: string;
  icon: ReactNode;
  label: ReactNode;
  value: string;
};

type RateBreakdownTooltipProps = {
  netRate?: string;
  rows?: RateBreakdownRow[];
  /** Which edge of the trigger the tooltip lines up with: `end` suits a right-aligned value cell. */
  align?: 'start' | 'end';
  className?: string;
  testId?: string;
  children: ReactNode;
};

/**
 * The DS stars mark that tags an incentive-boosted rate (Icons/Custom/
 * stars-filled). 12px wherever the comps draw it — beside the supply card's
 * Label 3 figure (859:37947) and inside the breakdown rows.
 */
export function RateBreakdownMark({ className }: { className?: string }) {
  return <StarsFilled className={cn('text-statusInfoSolid size-3 shrink-0', className)} aria-hidden />;
}

/**
 * Wraps whatever displays a net rate in the rate-breakdown tooltip (Figma
 * 1030:60841): the net rate over a hairline, then one row per part that adds
 * up to it. Shared by the Morpho vault and Pendle fixed-yield surfaces.
 *
 * Without `rows` there is nothing to break down and no tooltip mounts. Either
 * way the children stay in ONE inline-flex box, so a figure and its mark never
 * land in a value cell as two separate flex children.
 */
export function RateBreakdownTooltip({
  netRate,
  rows,
  align = 'end',
  className,
  testId,
  children
}: RateBreakdownTooltipProps) {
  if (!rows || netRate === undefined) {
    return <span className={cn('inline-flex items-center gap-1.5', className)}>{children}</span>;
  }

  return (
    <ResponsiveTooltip
      align={align}
      // A fixed 260px (not shrink-to-fit) so the two-column rows line up; it
      // keeps the shared chrome and takes the comp's own 12px gap column.
      contentClassName="flex w-[260px] max-w-none flex-col gap-3"
      trigger={
        <span tabIndex={0} className={cn('inline-flex items-center gap-1.5', className)} data-testid={testId}>
          {children}
        </span>
      }
    >
      <Row icon={<RateBreakdownMark />} label={<Trans>Net Rate</Trans>} value={netRate} emphasis />
      <span className="bg-borderPrimary h-px w-full shrink-0" aria-hidden />
      <div className="flex flex-col gap-2">
        {rows.map(row => (
          <Row key={row.key} icon={row.icon} label={row.label} value={row.value} />
        ))}
      </div>
    </ResponsiveTooltip>
  );
}

/**
 * One breakdown line. The net row is the emphasised pair — Label 5 on
 * fg-primary both sides; the contributing rows pair a Body 6 fg-secondary
 * label with a Label 6 figure.
 */
function Row({
  icon,
  label,
  value,
  emphasis = false
}: {
  icon: ReactNode;
  label: ReactNode;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span
        className={
          emphasis
            ? 'text-fgPrimary font-circle flex items-center gap-1.5 text-sm leading-4 font-medium tracking-[-0.28px]'
            : 'text-fgSecondary flex items-center gap-1.5 text-xs leading-[18px]'
        }
      >
        {icon}
        {label}
      </span>
      <span
        className={
          emphasis
            ? 'text-fgPrimary font-circle text-sm leading-4 font-medium tracking-[-0.28px]'
            : 'text-fgPrimary font-circle text-xs leading-3.5 font-medium tracking-[-0.24px]'
        }
      >
        {value}
      </span>
    </div>
  );
}
