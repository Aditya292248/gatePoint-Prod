// The public landing page: the risk, how Gatepoint answers it, what connects, why to trust it,
// and where to go next. It wears the signed-in app's tokens (.gp-app: black canvas, quiet grid,
// #4263EB / #719BFF, Source Sans 3) and its own motion (src/landing). It is dark-only marketing:
// .gp-theme-dark keeps it dark whichever theme the dashboard is set to.
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import '../landing/landing.css';
import SiteNav from '../landing/SiteNav';
import SiteFooter from '../landing/SiteFooter';
import Hero from '../landing/sections/Hero';
import Risk from '../landing/sections/Risk';
import HowItWorks from '../landing/sections/HowItWorks';
import Clients from '../landing/sections/Clients';
import Security from '../landing/sections/Security';
import FinalCta from '../landing/sections/FinalCta';
import { scrollToSection } from '../utils/scrollToSection';

export default function LandingPage() {
  const { hash } = useLocation();

  // Arriving from another page's link to a section (e.g. /#how-it-works from the docs).
  useEffect(() => {
    if (hash) scrollToSection(null, hash.slice(1));
  }, [hash]);

  return (
    <div className="gp-app gp-theme-dark min-h-screen overflow-x-clip bg-black text-white">
      <SiteNav />
      <main>
        <Hero />
        <Risk />
        <HowItWorks />
        <Clients />
        <Security />
        <FinalCta />
      </main>
      <SiteFooter />
    </div>
  );
}
