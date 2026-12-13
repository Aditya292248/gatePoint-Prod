import { Link } from 'react-router-dom';
import { Github } from 'lucide-react';

import logo from '../assets/gatepoint-logo.png';
import { DEMO_PATH, DOCS_PATH, GITHUB_URL } from './links';
import { LOGIN_PATH } from '../utils/returnTo';

const footLink = 'rounded-sm text-[15px] text-gp-fg-2 transition-colors duration-200 hover:text-white';

export default function SiteFooter() {
  return (
    <footer className="border-t border-white/[0.08] bg-black">
      <div className="mx-auto grid max-w-[1200px] gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr] lg:px-8">
        <div>
          <Link to="/" className="inline-flex items-center gap-2.5 rounded-md">
            <img src={logo} alt="" width={32} height={32} className="h-8 w-8 object-contain" />
            <span className="text-[19px] font-semibold tracking-tight text-white">Gatepoint</span>
          </Link>
          <p className="mt-4 max-w-sm text-[15px] leading-relaxed text-gp-fg-2">
            An open-source MCP gateway that keeps your credentials away from AI agents and puts a person in front of the
            calls that matter.
          </p>
        </div>
        <nav aria-label="Product">
          <p className="text-[15px] font-semibold text-white">Product</p>
          <ul className="mt-4 space-y-3">
            <li>
              <Link to={DEMO_PATH} className={footLink}>
                Try the demo
              </Link>
            </li>
            <li>
              <Link to={DOCS_PATH} className={footLink}>
                Docs
              </Link>
            </li>
            <li>
              <Link to={LOGIN_PATH} className={footLink}>
                Sign in
              </Link>
            </li>
          </ul>
        </nav>
        <nav aria-label="Project">
          <p className="text-[15px] font-semibold text-white">Project</p>
          <ul className="mt-4 space-y-3">
            <li>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                className={`${footLink} inline-flex items-center gap-2`}
              >
                <Github className="h-4 w-4" aria-hidden="true" />
                Source on GitHub
              </a>
            </li>
            <li className="text-[15px] text-gp-fg-2">Apache License 2.0</li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}
