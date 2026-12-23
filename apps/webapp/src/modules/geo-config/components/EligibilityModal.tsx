import { useState, type ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@/components/ui/button';
import { ResponsiveModalTitle } from '@/components/ui/responsive-modal';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { clearEligibilityInfoRequest, useEligibilityInfoRequested } from '@/hooks/ui/useEligibilityInfo';
import { TERMS_OF_USE_ELIGIBILITY_URL } from '@/lib/constants';
import { ArrowTopRight } from '@/modules/icons';
import { IllustrationForbiddenLocation } from '@/modules/icons/IllustrationForbiddenLocation';
import { ModalStepCarrier } from '@/modules/ui/components/ModalStepCarrier';
import { useIsUnobstructed, useRequestLapse } from '../hooks/useModalTurn';
import { AccessList, RegionModal, type AccessItem } from './RegionModal';

const NOT_AVAILABLE: AccessItem[] = ['browse', 'supply', 'stake', 'convert'];

function Region({ children, lists }: { children: ReactNode; lists: ReactNode }) {
  return (
    <div className="flex flex-col gap-6 px-5 pt-6 sm:px-8">
      <p className="text-fgSecondary text-xs leading-[18px]">{children}</p>
      {lists}
    </div>
  );
}

const TABS = [
  {
    id: 'general',
    label: <Trans>General</Trans>,
    content: (
      <>
        <div className="text-fgSecondary flex flex-col gap-[22px] px-5 py-6 text-sm leading-[22px] sm:px-8">
          <p>
            <Trans>
              Sky.money is a non-custodial interface to permissionless smart contracts on public blockchains.
              We do not custody your assets. You self-direct and approve every transaction from your own
              wallet. Crypto rules vary by country and change often.
            </Trans>
          </p>
          <p>
            <Trans>
              You are responsible for checking the rules, including tax rules, that apply where you live or
              are located. Get independent legal advice if you are unsure.
            </Trans>
          </p>
          <p>
            <Trans>
              Some features are restricted or unavailable in certain regions. Select a region above to see
              what applies there and see our Terms of Use for all prohibited jurisdictions. Do not use a VPN
              or similar tool to get around these restrictions.
            </Trans>
          </p>
        </div>
        <div className="px-5 pt-3 sm:px-8">
          <Button asChild variant="secondary" size="xl" className="w-full">
            <a href={TERMS_OF_USE_ELIGIBILITY_URL} target="_blank" rel="noopener noreferrer">
              <span>
                <Trans>Terms of Use</Trans>
              </span>
              <ArrowTopRight className="text-fgTertiary" />
            </a>
          </Button>
        </div>
      </>
    )
  },
  {
    id: 'us',
    label: <Trans>US</Trans>,
    content: (
      <Region
        lists={
          <>
            <AccessList kind="available" items={['browse', 'stake', 'convert', 'withdraw']} />
            <AccessList kind="unavailable" items={['supply']} />
          </>
        }
      >
        <Trans>
          Earn products on Sky.money are unavailable to anyone located, resident or established in the United
          States. You can still withdraw from positions you already hold, and use the features below.
        </Trans>
      </Region>
    )
  },
  {
    id: 'uk',
    label: <Trans>UK</Trans>,
    content: (
      <Region lists={<AccessList kind="unavailable" items={NOT_AVAILABLE} />}>
        <Trans>
          Sky.money is unavailable to anyone located, resident or established in the United Kingdom.
        </Trans>
      </Region>
    )
  },
  {
    id: 'sanctioned',
    label: <Trans>Sanctioned</Trans>,
    content: (
      <Region lists={<AccessList kind="unavailable" items={NOT_AVAILABLE} />}>
        <Trans>
          Sky.money is unavailable to anyone located, resident or established in a sanctioned country or
          region, or anyone subject to sanctions imposed by the US, EU, UK, UN or Cayman Islands.
        </Trans>
      </Region>
    )
  }
] as const;

type TabId = (typeof TABS)[number]['id'];

/** Mounted with the modal's content, so every opening starts on General. */
function EligibilityTabs() {
  const [tabId, setTabId] = useState<TabId>('general');
  const tab = TABS.find(({ id }) => id === tabId) ?? TABS[0];

  return (
    <Tabs value={tab.id} onValueChange={next => setTabId(next as TabId)}>
      <div className="px-5 pt-6 sm:px-8 sm:pt-8">
        <TabsList variant="pills" className="flex-wrap gap-2">
          {TABS.map(({ id, label }) => (
            <TabsTrigger key={id} variant="pill" value={id} className="min-w-14">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {/* One panel that follows the tab, so the carrier can ease the card
          between the tabs' heights as the transaction modal does its steps.
          The card's bottom padding is the panel's, not the tabs' own: the
          carrier lets a leaving tab show 4px past its edge (its
          overflow-clip-margin), and flush against the card's bottom that made
          the card scrollable for the length of the switch, flashing a
          scrollbar that pushed the content aside. */}
      <TabsContent value={tab.id} className="pb-5 sm:pb-8" data-testid="eligibility-modal-panel">
        <ModalStepCarrier activeKey={tab.id} layers={[{ key: tab.id, content: tab.content }]} />
      </TabsContent>
    </Tabs>
  );
}

/**
 * The eligibility rules, for everyone, restricted or not (Figma: Sky App: UI
 * 5512:9886). Opened from a product page's About section and from the footer
 * (`requestEligibilityInfo`).
 *
 * Like the limited access modal it doesn't stack on another screen: it waits
 * briefly for one to leave, and steps aside if one opens over it. The limited
 * access modal in turn waits for this one.
 */
export function EligibilityModal({ loaderCovering }: { loaderCovering: boolean }) {
  const isRequested = useEligibilityInfoRequested();
  const isUnobstructed = useIsUnobstructed(loaderCovering);
  const open = isRequested && isUnobstructed;
  useRequestLapse(isRequested, open, clearEligibilityInfoRequest);

  return (
    <RegionModal
      open={open}
      onClose={clearEligibilityInfoRequest}
      illustration={<IllustrationForbiddenLocation boxSize={64} />}
      testId="eligibility-modal"
    >
      <ResponsiveModalTitle className="sr-only">
        <Trans>Eligibility</Trans>
      </ResponsiveModalTitle>
      <EligibilityTabs />
    </RegionModal>
  );
}
