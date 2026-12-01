// /workspace/settings: personal API tokens, and where approval requests reach you (the Approvals
// inbox; Slack delivery is not built yet). Replaces the old /settings. The Slack install callback
// comes back with ?slack=installed or ?slack_error=<code>, so those open the Notifications tab.
import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import SlackCard from '../../../components/settings/SlackCard';
import PageHead from '../../shell/PageHead';
import { Panel, PanelRow, Tabs, type TabItem } from '../../ui/kit';
import { button } from '../../ui/styles';
import AccessTokensCard from './AccessTokensCard';

type Tab = 'tokens' | 'notifications';

const TABS: TabItem<Tab>[] = [
  { id: 'tokens', label: 'API tokens' },
  { id: 'notifications', label: 'Notifications' },
];

const SettingsPage: React.FC = () => {
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() =>
    params.get('tab') === 'notifications' || params.has('slack') || params.has('slack_error')
      ? 'notifications'
      : 'tokens',
  );

  return (
    <>
      <PageHead title="Settings" lede="Personal access and notifications." />
      <Tabs
        label="Settings"
        items={TABS}
        value={tab}
        onChange={setTab}
        panelId="settings-panel"
        className="border-b border-gp-line"
      />
      <div
        id="settings-panel"
        role="tabpanel"
        aria-label={TABS.find((item) => item.id === tab)?.label}
        className="flex flex-col gap-6"
      >
        {tab === 'tokens' ? (
          <AccessTokensCard />
        ) : (
          <Panel aria-label="Notifications">
            <PanelRow
              title="Approval inbox"
              description="Requests that need a decision wait in Approvals until someone approves or denies them."
            >
              <Link to="/approvals" className={button('default', 'sm')}>
                Open approvals
              </Link>
            </PanelRow>
            <SlackCard />
          </Panel>
        )}
      </div>
    </>
  );
};

export default SettingsPage;
