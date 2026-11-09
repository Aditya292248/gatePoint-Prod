import React from 'react';
import { Link } from 'react-router-dom';
import { Construction } from 'lucide-react';
import PageHead from '../shell/PageHead';
import { Tile } from '../ui/primitives';
import { button, card, cardPad, cx } from '../ui/styles';

/** Stand-in for app pages that are not built yet. */
const PlaceholderPage: React.FC<{ title: string; lede: string }> = ({ title, lede }) => (
  <>
    <PageHead title={title} lede={lede} />
    <section className={cx(card, cardPad, 'flex flex-wrap items-start gap-3.5')}>
      <Tile icon={Construction} />
      <div className="min-w-0 flex-1 text-sm/normal">
        <b>This page is on its way</b>
        <p className="mt-0.5 text-gray-400">It will appear here once the matching gateway endpoints are ready.</p>
      </div>
      <Link to="/home" className={button('default', 'sm')}>
        Back to Home
      </Link>
    </section>
  </>
);

export default PlaceholderPage;
