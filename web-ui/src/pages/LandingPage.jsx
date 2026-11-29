import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useScrollAnimation } from '../hooks/useScrollAnimation';
import { scrollToSection } from '../utils/scrollToSection';
import Navbar from '../components/layout/Navbar';
import HeroSection from '../components/sections/HeroSection';
import DemoSection from '../components/sections/DemoSection';
import FeaturesSection from '../components/sections/FeaturesSection';
import UseCasesSection from '../components/sections/UseCasesSection';
import CTASection from '../components/sections/CTASection';
import Footer from '../components/layout/Footer';

function LandingPage() {
  const visibleSections = useScrollAnimation(0.25);
  const { hash } = useLocation();

  // Arriving from another page's link to a section (e.g. /#demo from the docs).
  useEffect(() => {
    if (hash) scrollToSection(null, hash.slice(1));
  }, [hash]);

  return (
    <div className="relative min-h-screen scroll-smooth bg-gp-background text-white">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gp-grid bg-[length:120px_120px]" />
      <div className="relative z-10 flex min-h-screen flex-col">
        <Navbar />
        <main className="flex-1">
          <section className="relative min-h-screen">
            <div className="sticky top-0">
              <HeroSection isVisible={visibleSections.hero} />
            </div>
          </section>
          <section className="relative min-h-[160vh]">
            <div className="sticky top-24">
              <DemoSection isVisible={visibleSections.demo} />
            </div>
          </section>
          <section className="relative min-h-[220vh]">
            <div className="sticky top-24">
              <FeaturesSection isVisible={visibleSections.features} />
            </div>
          </section>
          <section className="relative min-h-[160vh]">
            <div className="sticky top-24">
              <UseCasesSection isVisible={visibleSections.usecases} />
            </div>
          </section>
          <section className="relative min-h-[120vh]">
            <div className="sticky top-24">
              <CTASection isVisible={visibleSections.cta} />
            </div>
          </section>
        </main>
        <Footer />
      </div>
    </div>
  );
}

export default LandingPage;
