// The public site's header (landing page and docs). Section links scroll on the landing page and
// go to the landing page's section from anywhere else.
import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, Github } from 'lucide-react';

import logo from '../assets/gatepoint-logo.png';
import { scrollToSection } from '../utils/scrollToSection';
import { DEMO_PATH, DOCS_PATH, GITHUB_URL, ctaArrow, ctaPrimary } from './links';
import { LOGIN_PATH } from '../utils/returnTo';

const navLink =
  'rounded-md px-3 py-2 text-[15px] font-medium text-gp-fg-2 transition-colors duration-200 hover:text-white';

function SectionLink({ id, children }: { id: string; children: React.ReactNode }) {
  const onLanding = useLocation().pathname === '/';
  if (onLanding) {
    return (
      <a href={`#${id}`} onClick={(event) => scrollToSection(event, id)} className={navLink}>
        {children}
      </a>
    );
  }
  return (
    <Link to={`/#${id}`} className={navLink}>
      {children}
    </Link>
  );
}

export default function SiteNav() {
  return (
    <header className="gp-app sticky top-0 z-50 w-full border-b border-white/[0.08] !bg-black/75 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link to="/" className="inline-flex shrink-0 items-center gap-2.5 rounded-md">
          <img src={logo} alt="" width={32} height={32} className="h-8 w-8 object-contain" />
          <span className="text-[19px] font-semibold tracking-tight text-white">Gatepoint</span>
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          <SectionLink id="how-it-works">How it works</SectionLink>
          <SectionLink id="security">Security</SectionLink>
          <Link to={DOCS_PATH} className={navLink}>
            Docs
          </Link>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className={`${navLink} inline-flex items-center gap-1.5`}
          >
            <Github className="h-4 w-4" aria-hidden="true" />
            GitHub
          </a>
        </nav>
        <div className="flex items-center gap-2">
          <Link to={LOGIN_PATH} className={`${navLink} hidden sm:inline-flex`}>
            Sign in
          </Link>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="Gatepoint on GitHub"
            className="grid h-11 w-11 place-items-center rounded-md text-gp-fg-2 transition-colors hover:text-white md:hidden"
          >
            <Github className="h-5 w-5" aria-hidden="true" />
          </a>
          <Link to={DEMO_PATH} className={`${ctaPrimary} !min-h-[40px] !px-4 !text-[15px]`}>
            Try the demo
            <ArrowRight className={ctaArrow} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </header>
  );
}
