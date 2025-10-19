import React, { useMemo, useState } from 'react';
import { Key, Copy, Check, Sparkles } from 'lucide-react';
import SimpleTopNav from '../components/layout/SimpleTopNav';
import { useAgentsContext } from '../context/AgentsContext';

interface PersonalToken {
  id: string;
  value: string;
  createdAt: string;
}

const generateTokenValue = () => {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID().replace(/-/g, '');
  }

  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
};

const SettingsPage: React.FC = () => {
  const { user } = useAgentsContext();
  const [tokens, setTokens] = useState<PersonalToken[]>([]);
  const [copiedTokenId, setCopiedTokenId] = useState('');

  const initials = useMemo(() => user.firstName.charAt(0).toUpperCase(), [user.firstName]);

  const handleGenerate = () => {
    const newToken: PersonalToken = {
      id: `pat_${Date.now()}`,
      value: generateTokenValue(),
      createdAt: new Date().toISOString(),
    };
    setTokens((prev) => [newToken, ...prev]);
  };

  const handleCopy = async (token: PersonalToken) => {
    try {
      await navigator.clipboard.writeText(token.value);
      setCopiedTokenId(token.id);
      setTimeout(() => setCopiedTokenId(''), 2000);
    } catch (error) {
      console.error('Failed to copy token', error);
    }
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <SimpleTopNav />
      <div className="mx-auto max-w-4xl px-6 pb-16 pt-10">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gray-900 text-xl font-bold text-white">
            {initials}
          </div>
          <div>
            <h1 className="text-2xl font-semibold">Account settings</h1>
            <p className="text-sm text-gray-400">Manage personal access tokens for automations and integrations.</p>
          </div>
        </div>

        <section className="mt-10 rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gray-800 text-gray-200">
                <Key className="h-6 w-6" />
              </div>
              <div>
                <h2 className="text-lg font-semibold">Personal access tokens</h2>
                <p className="text-sm text-gray-400">
                  Generate tokens to authenticate API requests outside of the dashboard.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleGenerate}
              className="flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-black transition hover:bg-emerald-400"
            >
              <Sparkles className="h-4 w-4" />
              Generate new PAT
            </button>
          </div>

          <div className="mt-6 space-y-3">
            {tokens.length === 0 ? (
              <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/60 p-6 text-center text-sm text-gray-400">
                No personal access tokens yet. Generate one to get started.
              </div>
            ) : (
              tokens.map((token) => (
                <div
                  key={token.id}
                  className="flex flex-col gap-3 rounded-xl border border-gray-800 bg-gray-900/70 p-4 md:flex-row md:items-center md:justify-between"
                >
                  <div>
                    <div className="text-sm font-semibold text-white">{token.value}</div>
                    <div className="text-xs text-gray-500">Issued {new Date(token.createdAt).toLocaleString()}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(token)}
                    className="flex items-center gap-2 rounded-lg border border-gray-800 px-3 py-2 text-xs font-semibold text-gray-200 transition hover:border-gray-700 hover:text-white"
                  >
                    {copiedTokenId === token.id ? (
                      <>
                        <Check className="h-4 w-4" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4" /> Copy
                      </>
                    )}
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};

export default SettingsPage;

