import { useEffect, useMemo, useRef, useState } from 'react';

const CodeExampleSection = ({ isVisible }) => {
  const prompts = useMemo(
    () => [
      { question: 'What should your project be called?', answer: 'my-agent' },
      { question: 'Where should we create it?', answer: './my-agent' },
      { question: 'Gateway base URL?', answer: 'https://localhost:3000' },
      { question: 'How would you like to authenticate?', answer: 'Personal access token' },
      { question: 'Personal access token', answer: '••••-gatepoint-token' },
      { question: 'Agent display name (optional)', answer: 'My Agent' },
      { question: 'Store a local Ed25519 key for this agent?', answer: 'yes' },
      { question: 'Save the generated policy?', answer: 'yes' },
    ],
    [],
  );

  const [terminalLines, setTerminalLines] = useState([]);
  const [activeLine, setActiveLine] = useState(null);
  const hasAnimatedRef = useRef(false);

  useEffect(() => {
    if (!isVisible || hasAnimatedRef.current) {
      return () => undefined;
    }

    hasAnimatedRef.current = true;
    let isCancelled = false;
    const timers = [];
    const waits = [];

    const cleanup = () => {
      timers.forEach((timer) => clearInterval(timer));
      waits.forEach(({ timeout, resolve }) => {
        clearTimeout(timeout);
        resolve();
      });
    };

    const wait = (ms) =>
      new Promise((resolve) => {
        if (isCancelled) {
          resolve();
          return;
        }

        const timeout = setTimeout(() => {
          resolve();
        }, ms);
        waits.push({ timeout, resolve });
      });

    const typeLine = (text, { prefix = '', targetIndex = null, base = '' } = {}) =>
      new Promise((resolve) => {
        if (isCancelled) {
          resolve();
          return;
        }

        let linePosition = targetIndex;

        if (linePosition === null) {
          setTerminalLines((prev) => {
            linePosition = prev.length;
            return [...prev, prefix];
          });
        }

        const resolvedPrefix = linePosition === targetIndex ? base : prefix;
        setActiveLine(linePosition);

        let charIndex = 0;
        const interval = setInterval(() => {
          if (isCancelled) {
            clearInterval(interval);
            resolve();
            return;
          }

          charIndex += 1;
          const nextContent = `${resolvedPrefix}${text.slice(0, charIndex)}`;
          setTerminalLines((prev) => prev.map((line, idx) => (idx === linePosition ? nextContent : line)));

          if (charIndex >= text.length) {
            clearInterval(interval);
            const timeout = setTimeout(() => {
              resolve();
            }, 220);
            waits.push({ timeout, resolve });
          }
        }, 36);

        timers.push(interval);
      });

    const pushLine = (text, { activate = false } = {}) => {
      if (isCancelled) {
        return -1;
      }

      let index = -1;
      setTerminalLines((prev) => {
        index = prev.length;
        return [...prev, text];
      });

      setActiveLine(activate ? index : null);
      return index;
    };

    const run = async () => {
      await typeLine('npx gatepoint create-agent', { prefix: '$ ' });
      await wait(260);

      // Blank line after command
      pushLine('');

      for (const prompt of prompts) {
        const questionIndex = pushLine(`? ${prompt.question} `, { activate: true });
        await wait(240);
        await typeLine(prompt.answer, {
          targetIndex: questionIndex,
          base: `? ${prompt.question} `,
        });
        await wait(180);
        setActiveLine(null);
      }

      pushLine('✔ Agent workspace scaffolded.');
      await wait(320);
      pushLine('$ ', { activate: true });
    };

    run();

    return () => {
      isCancelled = true;
      cleanup();
    };
  }, [isVisible, prompts]);

  return (
    <section
      id="code"
      className={`px-4 py-24 scroll-mt-24 transition-all duration-700 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="mx-auto grid max-w-6xl items-start gap-12 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-8">
          <span className="inline-flex w-fit items-center gap-2 rounded-full bg-white/5 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.35em] text-white/70">
            Launch in minutes
          </span>
          <div className="space-y-6">
            <h2 className="text-4xl md:text-5xl font-semibold text-white">Create a secured agent from the CLI</h2>
            <p className="text-base sm:text-lg text-white/70">
              Ship your first Gateway-protected workflow with a single command. Gatepoint provisions keys, scaffolds
              policies, and walks your team through reviews automatically.
            </p>
          </div>
          <div className="rounded-3xl border border-gp-neutral-border bg-gp-surface/85 p-8 shadow-[0_40px_120px_-60px_rgba(0,0,0,0.75)]">
            <div className="flex items-center justify-between pb-6">
              <div>
                <p className="text-xs uppercase tracking-[0.3em] text-white/60">Gatepoint CLI</p>
                <p className="mt-2 text-xl font-semibold text-white">Bootstrap an agent workspace</p>
              </div>
              <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white/80">
                npx
              </span>
            </div>
            <div className="mt-6 rounded-2xl border border-gp-neutral-border bg-black/80 p-6 font-mono text-sm leading-relaxed text-white/90">
              <div className="space-y-1" aria-live="polite">
                {terminalLines.length === 0 ? (
                  <div className="text-white/40">$ npx gatepoint create-agent</div>
                ) : (
                  terminalLines.map((line, idx) => (
                    <div key={`${idx}-${line.slice(0, 8)}`} className="flex">
                      <span className="whitespace-pre-wrap">{line}</span>
                      {activeLine === idx ? <span className="ml-1 animate-pulse text-white/60">▌</span> : null}
                    </div>
                  ))
                )}
              </div>
            </div>
            <p className="mt-6 text-sm text-white/60">
              The guided CLI walks you through tenant keys, agent enrollment, and policy templates so you can stay
              focused on product logic.
            </p>
          </div>
        </div>
        <div className="space-y-6 rounded-3xl border border-gp-neutral-border bg-gp-surface/70 p-8">
          <h3 className="text-lg font-semibold text-white">What the wizard sets up</h3>
          <ul className="space-y-5 text-sm text-white/70">
            <li className="flex items-start gap-3">
              <span className="mt-1 h-2 w-2 rounded-full bg-white/70" />
              <span>Ed25519 credentials paired with your tenant.</span>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-1 h-2 w-2 rounded-full bg-white/70" />
              <span>Policy starter kit covering allow, deny, and approval flows.</span>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-1 h-2 w-2 rounded-full bg-white/70" />
              <span>Workspace dashboards wired to Gatepoint monitoring.</span>
            </li>
            <li className="flex items-start gap-3">
              <span className="mt-1 h-2 w-2 rounded-full bg-white/70" />
              <span>CLI-generated policies synced directly to approvals.</span>
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
};

export default CodeExampleSection;
