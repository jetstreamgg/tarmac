import { ReactNode, useState } from 'react';
import { ChevronLeft, File, MapPin } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { cn } from '@/lib/cn';
import { stickyRailClasses } from '@/modules/layout/components/shellLayoutClasses';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AppLink } from '@/lib/navigation';
import { ROUTES } from '@/lib/routes';
import { recallEarnFilterSearch } from '@/lib/earnFilterMemory';
import { IconboxStatus } from '@/components/ui/iconbox';
import { PageHeading } from '@/components/ui/page-header';
import { BP, useBreakpointIndex } from '@/hooks';
import { eligibilityInfoButtonProps } from '@/hooks/ui/useEligibilityInfo';
import { NetworkSelect, useNetworkTitleBadge } from '@/modules/ui/components/NetworkSelect';

/**
 * The reusable product-detail layout (Track C, C3 — "the gate"). Earn products
 * (Savings/Vaults/Rewards/Pendle/Expert), Portfolio consumers, and Stake all
 * render through this single template; the slot/props interface below is FROZEN
 * at C3 acceptance (Migration Mechanics conventions §5) — changing it reopens
 * C3, so consumer tracks fill the slots, never edit the template ad-hoc.
 *
 * Layer rule (mirrors EarnTable): this lives in components/product and imports
 * only components/ui + lib + hooks types. Every module-specific visual (token
 * icon, network selector, chart, position card, transactions table) is INJECTED
 * as a slot by the owning module's composition — the template never reaches into
 * a module.
 *
 * Reference consumer: SavingsProductDetail (mounted full-width at /earn/savings
 * via staticData.fullWidth) — copy its slot wiring for new products.
 */

export interface ProductDetailToken {
  /** Token image node injected by the module — a bare 48px `<TokenIcon/>`; the template supplies the DS ring. */
  icon: ReactNode;
  /**
   * Product-family status tint for the header ring + dot (Iconbox / Status):
   * Morpho vaults `info` (blue), Pendle fixed `success` (green); omit for the
   * neutral borderTertiary ring. Optional — additive to the frozen C3 contract.
   */
  status?: 'success' | 'info';
}

/**
 * Going back to the Earn marketplace restores the filters it was left under
 * (APP-457). `retainOnNavigate` — which AppLink applies — drops them, so the
 * href has to carry them; AppLink merges a query string on the href over the
 * retained params. The memory is written by /earn itself and reads empty when
 * it was last seen unfiltered, so a clean landing needs no special case.
 */
export function backToMarketplace(backHref: string): string {
  if (backHref !== ROUTES.EARN) return backHref;
  const search = new URLSearchParams(recallEarnFilterSearch()).toString();
  return search ? `${backHref}?${search}` : backHref;
}

/** One row of the Details grid. The module supplies icon/label/value. */
export interface ProductDetailRow {
  id: string;
  icon: ReactNode;
  label: ReactNode;
  value: ReactNode;
  /** Info glyph after the label (the rate rows' explainer, APP-540). */
  info?: ReactNode;
}

/**
 * Detail-row value backed by an async read: skeleton while the read is in
 * flight, the dash once it settles with nothing — so the dash keeps meaning
 * "no value exists" rather than "not loaded yet".
 */
export function DetailValue({ value, loading }: { value?: ReactNode; loading: boolean }) {
  if (value !== undefined && value !== null) return <>{value}</>;
  return loading ? <Skeleton className="h-4 w-14" /> : <>{'–'}</>;
}

export interface ProductDetailAbout {
  body: ReactNode;
  /**
   * The product's User Risk Documentation. When set, the action row follows the
   * body: "User Risks", which opens it, and "Eligibility", which opens the
   * eligibility modal.
   */
  learnMoreHref?: string;
}

export interface ProductDetailTemplateProps {
  /** Back-link destination (e.g. ROUTES.EARN). */
  backHref: string;
  /** Back-link label; defaults to "Back to products". */
  backLabel?: ReactNode;
  token: ProductDetailToken;
  /** The heading — the product's name alone (the h1's accessible name). */
  title: ReactNode;
  /**
   * Title-suffix badges (a provider mark such as "Powered by Morpho"), placed
   * by `PageHeading`'s badge slot 12px after the name; the phone tier's
   * network badge (see `networkChainIds`) follows them in the same row.
   */
  titleBadges?: ReactNode;
  /** The DS Body 6 line under the title (a maturity date, a description). */
  titleSubtitle?: ReactNode;
  /**
   * The chains the product runs on — drives the header's network control.
   * Several chains: the NetworkSelect dropdown (pill right of the title from
   * md up; a full-width labelled row under it on phones, M6.3 486:20732).
   * One chain (or a Safe, which follows the Safe app): nothing to switch, so from md up a static
   * pill states the chain, and on phones the DS title-suffix badge takes its
   * place beside the title (1295:20810) — a control-shaped row with just an
   * icon in it read as broken. Omit for no network control at all.
   */
  networkChainIds?: number[];
  /** Test id on the network control (pill, row or badge). */
  networkTestId?: string;
  /** Top-left: the Rate/TVL chart. */
  chart: ReactNode;
  /** Top-right: the "My position" card. */
  position: ReactNode;
  details: ProductDetailRow[];
  detailsTitle?: ReactNode;
  /**
   * Optional product-specific section rendered between Details and About (e.g.
   * the Vaults "Strategy" allocation breakdown). The template owns the section +
   * heading chrome (like Details/About/Transactions); the consumer supplies the
   * title + body. Backward-compatible — consumers that don't need it (Savings)
   * simply omit it.
   */
  afterDetails?: { title: ReactNode; body: ReactNode };
  about: ProductDetailAbout;
  aboutTitle?: ReactNode;
  /** The transactions table. */
  transactions: ReactNode;
  transactionsTitle?: ReactNode;
  /** Optional control at the right of the Transactions heading (e.g. a filter). */
  transactionsAction?: ReactNode;
  dataTestId?: string;
}

/**
 * Token title-icon slot. The module injects a bare 48px token logo; the
 * template rings it with the DS 64px Iconbox / Status (Headers pattern,
 * Figma 5039:35306) so the header ring treatment never drifts per product.
 */
function ProductTitleIcon({ token }: { token: ProductDetailToken }) {
  return (
    <div className="shrink-0" data-testid="product-detail-token-icon">
      {/* M6.3 mobile header ring is 56px (486:20720); 64 from md. */}
      <IconboxStatus size="l" type={token.status} className="size-14 md:size-16">
        {token.icon}
      </IconboxStatus>
    </div>
  );
}

/* font-medium is load-bearing: font-circle alone falls to `normal` (400), which
   resolves to Circular Book 450 — the DS has no Circular Book, every Headings-family
   style is weight 500 (font-weight/label). */
function SectionHeading({ className, children }: { className?: string; children: ReactNode }) {
  return <h2 className={cn('text-text font-circle text-lg font-medium', className)}>{children}</h2>;
}

/* M6.3 section-heading scale (486:20706): Details/About step down to Label 4,
   Transactions steps up to Heading 6; both return to Label 3 (18/22, -0.36px,
   comp 859:35722) at md. */
const minorHeadingClasses =
  'text-base leading-[18px] tracking-[-0.32px] md:text-lg md:leading-[22px] md:tracking-[-0.36px]';
const majorHeadingClasses =
  'text-xl leading-[22px] tracking-[-0.4px] md:text-lg md:leading-[22px] md:tracking-[-0.36px]';

function DetailsSection({
  title,
  details,
  className
}: {
  title?: ReactNode;
  details: ProductDetailRow[];
  className?: string;
}) {
  return (
    // Figma Annotations R2 (measured): the Details block's heading→list gap is
    // 32px, matching the Stake Statistics Details strip. Specific to Details —
    // About stays 16px and Transactions 24px.
    <section className={cn('flex flex-col gap-8', className)} data-testid="product-detail-details">
      <SectionHeading className={minorHeadingClasses}>{title ?? <Trans>Details</Trans>}</SectionHeading>
      {/* Figma Annotations R2 F1 (measured, 1512px frame): 20px between the two
          columns, 24px row-to-row (owned by the grid's gap-y, not per-row
          padding), 12px content→divider inside each row. */}
      <div className="grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-2">
        {details.map(row => (
          <div
            key={row.id}
            className="border-borderPrimary flex items-center justify-between gap-4 border-b pb-3"
          >
            {/* Desktop comp (859:35723): label Body 5 (Graphik 14/22), value
                Label 4 (Circular Medium 16/18, -0.32px). Mobile keeps the M6.3
                step-down — Body 6 labels and Label 5 values (486:20706). */}
            <span className="text-fgSecondary flex items-center gap-1.5 text-xs leading-[18px] md:gap-2 md:text-sm md:leading-[22px]">
              {row.icon}
              {row.label}
              {row.info}
            </span>
            <span className="text-text font-circle text-right text-sm leading-4 font-medium tracking-[-0.28px] md:text-base md:leading-[18px] md:tracking-[-0.32px]">
              {row.value}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function AboutSection({
  title,
  about,
  className
}: {
  title?: ReactNode;
  about: ProductDetailAbout;
  className?: string;
}) {
  return (
    <section className={cn('flex flex-col gap-4', className)} data-testid="product-detail-about">
      <SectionHeading className={minorHeadingClasses}>{title ?? <Trans>About</Trans>}</SectionHeading>
      {/* Body 5 on fg-secondary with an inline fg-brand-primary link
          (Figma 859:35769). Named explicitly rather than left to textSecondary:
          that token used to be the legacy lavender (rgba(198,194,255,.8)) and
          read as purple next to the comp's gray — APP-432 item 10. Dark has
          since been flipped onto fg-secondary too, so the two now match. */}
      <div className="text-fgSecondary font-graphik text-sm leading-[22px]">{about.body}</div>
      {about.learnMoreHref && (
        // Figma 5447:219269: equal thirds, 32px under the body. The third
        // column is left for an action to come; on phones the row is two up.
        <div
          className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4"
          data-testid="product-detail-about-actions"
        >
          <Button asChild variant="secondary" size="l">
            <a href={about.learnMoreHref} target="_blank" rel="noreferrer">
              <File className="text-fgSecondary" />
              {/* In a span: as a bare text node the icon would be the button's only
                  element child, and lose its 8px gap to the size recipe's edge margins. */}
              <span>
                <Trans>User Risks</Trans>
              </span>
            </a>
          </Button>
          <Button variant="secondary" size="l" {...eligibilityInfoButtonProps}>
            <MapPin className="text-fgSecondary" />
            <span>
              <Trans>Eligibility</Trans>
            </span>
          </Button>
        </div>
      )}
    </section>
  );
}

function TransactionsSection({
  title,
  action,
  children,
  className
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    // M6.3 (486:20827): on mobile the action drops under the heading as its
    // own full-width row (24px below the heading, 32px above the cards).
    <section
      className={cn('flex flex-col gap-8 md:gap-4', className)}
      data-testid="product-detail-transactions"
    >
      <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
        <SectionHeading className={majorHeadingClasses}>
          {title ?? <Trans>Transactions</Trans>}
        </SectionHeading>
        {action}
      </div>
      {children}
    </section>
  );
}

export function ProductDetailTemplate({
  backHref,
  backLabel,
  token,
  title,
  titleBadges,
  titleSubtitle,
  networkChainIds,
  networkTestId = 'product-detail-network',
  chart,
  position,
  details,
  detailsTitle,
  afterDetails,
  about,
  aboutTitle,
  transactions,
  transactionsTitle,
  transactionsAction,
  dataTestId = 'product-detail'
}: ProductDetailTemplateProps) {
  // Snapshot at mount rather than reading storage on every render: the memory
  // can't change while a product page is up (only /earn writes it), so this is
  // a value, not a subscription.
  const [backTo] = useState(() => backToMarketplace(backHref));

  const { bpi } = useBreakpointIndex();
  const isMobile = bpi < BP.md;
  const networkBadge = useNetworkTitleBadge(networkChainIds, networkTestId);

  return (
    // Figma Annotations R2 F2: 120px page-bottom padding below the last
    // section, measured on the 1512px frame (matches the `md:pb-30` recipe
    // ConnectedPortfolio already uses for the same spec); top inset unchanged.
    <div className="flex w-full flex-col gap-8 py-4 md:pt-10 md:pb-30" data-testid={dataTestId}>
      {/* Header (Patterns/Headers, Savings type 5039:35173): Label 5 back-link
          over the ringed-icon + Heading 3 title row, network pill right. The
          DS 17px icon-title gap is normalized to 16. M6.3 mobile (486:20720):
          Label 6 back-link, 56px ring + Heading 5 title, and the network
          selector drops to its own full-width row 32px under the title. */}
      <div className="flex flex-col gap-4 md:gap-8">
        <AppLink
          to={backTo}
          className="text-fgSecondary hover:text-fgPrimary font-circle focus-visible:outline-focusRing flex w-fit items-center gap-1.5 rounded-xs text-xs leading-[14px] font-medium tracking-[-0.24px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 md:text-sm md:leading-4 md:tracking-[-0.28px]"
          data-testid="product-detail-back"
        >
          <ChevronLeft className="size-4" />
          {backLabel ?? <Trans>Back to products</Trans>}
        </AppLink>
        <div className="flex flex-col items-stretch gap-8 md:flex-row md:items-center md:justify-between md:gap-4">
          <div className="flex items-center gap-3 md:gap-4">
            <ProductTitleIcon token={token} />
            {/* Title, then its badges (provider mark, and on phones the
                single-chain network badge) in PageHeading's slot: 12px after
                the name (1295:20810), wrapping under it, outside the h1. */}
            <PageHeading
              size="md"
              className="text-2xl leading-[26px] tracking-[-0.48px] md:text-[32px] md:leading-[35px] md:tracking-[-0.64px]"
              badges={
                titleBadges || networkBadge ? (
                  <>
                    {titleBadges}
                    {networkBadge}
                  </>
                ) : undefined
              }
              subtitle={titleSubtitle}
            >
              {title}
            </PageHeading>
          </div>
          {networkChainIds &&
            !networkBadge &&
            (isMobile ? (
              // M6.3 (486:20732): full-width labelled row under the title — 24px
              // chain icon + Label 6 name left, chevron flush right.
              <NetworkSelect
                chainIds={networkChainIds}
                dataTestId={networkTestId}
                triggerClassName="w-full [&>svg:last-child]:ml-auto"
                labelClassName="font-circle text-xs leading-[14px] font-medium tracking-[-0.24px]"
              />
            ) : (
              <NetworkSelect chainIds={networkChainIds} dataTestId={networkTestId} />
            ))}
        </div>
      </div>

      {/* Body on the design grid at every tier (M3): 4 columns on mobile,
          8 on tablet, 12 at desktop — 20px gaps below desktop, 32px at it.
          From the tablet seam (lg, 912) up two panes sit side by side: the
          left pane (5 of 8 cols; 8 of 12 at desktop) is a single uniform
          stack — chart, Details, the optional afterDetails section, About,
          Transactions — all one gap; the right pane (3 of 8; 4 of 12 at
          desktop, self-start) holds the position card at its own height. The
          5|3 split is the Design QA tablet-grid frame (2800:91732: 587|351 in
          1022px of app beside a wallet extension panel, APP-549). On the phone
          tier the left pane dissolves (`contents`) and every block spans the
          full row, so everything stacks, with `order` slotting the card first
          (M6.3, 486:20706 — the position/hero card leads on phones): position
          → chart → details → …. */}
      <div
        className="desktop:grid-cols-12 desktop:gap-8 grid grid-cols-4 gap-x-5 gap-y-10 sm:grid-cols-8"
        data-testid="product-detail-body"
      >
        {/* Figma Annotations R2 F2 (measured, 1512px frame; the tablet-grid
            frame 2800:91732 measures the same): chart, Details, afterDetails,
            About and Transactions are ONE uniform stack — 80px apart from the
            tablet seam up, via this wrapper's own `gap-20` once it becomes a
            real flex column. On the phone tier the wrapper is `contents`, so
            it can't own a gap; the outer grid's `gap-y-10` (40px) is what
            actually separates these — and it also separates the rail
            (position, order-1) from the chart, which must stay untouched — so
            each section past the first (order-3 and up) carries `mt-2` (8px)
            to top the grid's 40px up to the same 48px the stack used on phones
            before this change, cancelled by `lg:mt-0` once the flex `gap-20`
            takes over. */}
        <div
          className="desktop:col-span-8 contents lg:col-span-5 lg:flex lg:flex-col lg:gap-20"
          data-testid="product-detail-left-pane"
        >
          <div className="order-2 col-span-full">{chart}</div>
          <DetailsSection
            title={detailsTitle}
            details={details}
            className="order-3 col-span-full mt-2 lg:mt-0"
          />
          {afterDetails && (
            <section
              className="order-4 col-span-full mt-2 flex flex-col gap-4 lg:mt-0"
              data-testid="product-detail-after-details"
            >
              <SectionHeading className={minorHeadingClasses}>{afterDetails.title}</SectionHeading>
              {afterDetails.body}
            </section>
          )}
          <AboutSection title={aboutTitle} about={about} className="order-5 col-span-full mt-2 lg:mt-0" />
          <TransactionsSection
            title={transactionsTitle}
            action={transactionsAction}
            className="order-6 col-span-full mt-2 lg:mt-0"
          >
            {transactions}
          </TransactionsSection>
        </div>
        {/* Figma 2829:138694 ("Sticky component following the user's viewport"):
            from the tablet seam up (lg, where the two panes sit side by side)
            the position card pins while the left pane scrolls past it.
            It sticks flush under the 88px navbar, no gap (comp 3686:10990).
            Sticky needs every
            ancestor up to the document to NOT be a scroll container — which is
            why AppContainer clips horizontal overflow with `overflow-x-clip`
            rather than `-hidden` (hidden forces overflow-y to auto). A card
            taller than the viewport minus that offset still pins at its top;
            no inner scrolling — the comps don't want it, and no current card
            gets that tall at this tier. Below the tablet seam the card leads
            the stack and scrolls normally. */}
        <div
          className={cn(
            'desktop:col-span-4 desktop:col-start-9 order-1 col-span-full lg:col-span-3 lg:col-start-6 lg:row-start-1',
            stickyRailClasses
          )}
          data-testid="product-detail-right-pane"
        >
          {position}
        </div>
      </div>
    </div>
  );
}
