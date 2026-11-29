import React from 'react';
import SlackCard from '../../../components/settings/SlackCard';
import PageHead from '../../shell/PageHead';
import AccessTokensCard from './AccessTokensCard';

/** /workspace/settings: the Slack app install and your personal access tokens. Replaces the old /settings. */
const SettingsPage: React.FC = () => (
  <>
    <PageHead
      title="Settings"
      lede="Your workspace's Slack app (approval cards in Slack aren't available yet) and your personal access tokens."
    />
    {/* SlackCard brings its own top margin from the old page; the shell's gap spaces it here. */}
    <div className="[&>section]:mt-0">
      <SlackCard />
    </div>
    <AccessTokensCard />
  </>
);

export default SettingsPage;
