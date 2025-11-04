const CodeExampleSection = ({ isVisible }) => {
  return (
    <section
      id="code"
      className={`py-28 px-4 scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="max-w-6xl mx-auto">
        <div className="text-center mb-14">
          <span className="inline-flex items-center rounded-full border border-gp-primary/30 bg-[#0e0e0e] px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.35em] text-gp-primary mb-4">
            launch in minutes
          </span>
          <h2 className="text-4xl md:text-5xl font-semibold text-white mb-4">Create a secured agent from the CLI</h2>
          <p className="text-base sm:text-lg text-gray-400 max-w-3xl mx-auto">
            Ship your first Gateway-protected workflow with a single command. Gatepoint provisions keys, scaffolds policies, and walks your team through reviews automatically.
          </p>
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="relative rounded-3xl border border-gp-muted/70 bg-[#0e0e0e]/90 p-8 shadow-[0_40px_120px_-60px_rgba(0,0,0,0.75)]">
            <div className="flex items-center justify-between border-b border-gp-muted/60 pb-6">
              <div>
                <p className="text-xs uppercase tracking-[0.3em] text-gray-500">Gatepoint CLI</p>
                <p className="mt-2 text-xl font-semibold text-white">Bootstrap an agent workspace</p>
              </div>
              <span className="rounded-full border border-gp-primary/40 bg-gp-primary/10 px-3 py-1 text-xs font-medium text-gp-primary">npx</span>
            </div>
            <pre className="mt-6 rounded-2xl border border-gp-muted/60 bg-[#070707] p-6 text-sm sm:text-base font-mono leading-relaxed text-gp-highlight/90">
{`npx gatepoint create-agent

# or connect an existing workspace
npx gatepoint integrate`}
            </pre>
            <p className="mt-6 text-sm text-gray-400">
              The guided CLI walks you through tenant keys, agent enrollment, and policy templates so you can stay focused on product logic.
            </p>
          </div>
          <div className="rounded-3xl border border-gp-primary/20 bg-[#070707]/90 p-8">
            <h3 className="text-lg font-semibold text-white">What the wizard sets up</h3>
            <ul className="mt-6 space-y-5 text-sm text-gray-300">
              <li className="flex items-start gap-3">
                <span className="mt-1 h-2 w-2 rounded-full bg-gp-primary" />
                <span>Ed25519 credentials paired with your tenant.</span>
              </li>
              <li className="flex items-start gap-3">
                <span className="mt-1 h-2 w-2 rounded-full bg-gp-primary" />
                <span>Policy starter kit covering allow, deny, and approval flows.</span>
              </li>
              <li className="flex items-start gap-3">
                <span className="mt-1 h-2 w-2 rounded-full bg-gp-primary" />
                <span>Workspace dashboards wired to Gatepoint monitoring.</span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
};

export default CodeExampleSection;
