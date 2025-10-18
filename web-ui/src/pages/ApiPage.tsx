import React, { useState, useEffect, useCallback } from 'react';
import {
  Key,
  Copy,
  RotateCcw,
  Trash2,
  Plus,
  Eye,
  EyeOff,
  Calendar,
  Shield,
  CheckCircle,
  Loader2,
  Terminal
} from 'lucide-react';
import DashboardLayout from '../components/layout/DashboardLayout';
import {
  dashboardApi,
  type PersonalAccessTokenMetadata,
  type IssuePersonalAccessTokenResponse,
} from '../services/dashboardApi';
import { getAdminTokenCookie, refreshAdminTokenCookie, clearAdminTokenCookie } from '../utils/adminToken';

const isBrowser = typeof window !== 'undefined';

const getStoredPortalValue = (key: string) => {
  if (!isBrowser) {
    return '';
  }
  return window.localStorage.getItem(key) ?? '';
};

type TenantContext = {
  id: string;
  name: string;
};

type TenantMetadataState = {
  id: string;
  name: string;
  hasApiKey: boolean;
  apiKeyActive: boolean;
  apiKeyCreatedAt: string;
  apiKeyExpiresAt: string;
  apiKeyRevokedAt: string;
};

const ApiPage: React.FC = () => {
  const initialAdminToken = typeof document !== 'undefined' ? getAdminTokenCookie() : '';
  
  const [adminToken, setAdminToken] = useState(initialAdminToken);
  const [loading, setLoading] = useState(() => initialAdminToken.length > 0);
  const [error, setError] = useState('');
  const [tenantContext, setTenantContext] = useState<TenantContext>(() => ({
    id: getStoredPortalValue('conduit.portalTenantId'),
    name: getStoredPortalValue('conduit.portalTenantName'),
  }));
  const [tenantMetadata, setTenantMetadata] = useState<TenantMetadataState>(() => ({
    id: getStoredPortalValue('conduit.portalTenantId'),
    name: getStoredPortalValue('conduit.portalTenantName'),
    hasApiKey: false,
    apiKeyActive: false,
    apiKeyCreatedAt: '',
    apiKeyExpiresAt: '',
    apiKeyRevokedAt: '',
  }));
  const [issuedTenantApiKey, setIssuedTenantApiKey] = useState('');
  const [issuingTenantApiKey, setIssuingTenantApiKey] = useState(false);
  const [tenantApiKeyError, setTenantApiKeyError] = useState('');
  const [revokingTenantApiKey, setRevokingTenantApiKey] = useState(false);
  const [revokeTenantApiKeyError, setRevokeTenantApiKeyError] = useState('');
  const [personalAccessTokens, setPersonalAccessTokens] = useState<PersonalAccessTokenMetadata[]>([]);
  const [issuingPersonalAccessToken, setIssuingPersonalAccessToken] = useState(false);
  const [issuedPersonalAccessToken, setIssuedPersonalAccessToken] = useState<IssuePersonalAccessTokenResponse | null>(null);
  const [personalAccessTokenError, setPersonalAccessTokenError] = useState('');
  const [revokingPersonalAccessTokenId, setRevokingPersonalAccessTokenId] = useState('');
  const [revokePersonalAccessTokenError, setRevokePersonalAccessTokenError] = useState('');
  
  // UI state
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showTokens, setShowTokens] = useState<{ [key: string]: boolean }>({});
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [showAllTokens, setShowAllTokens] = useState(false);
  const [tokensPage, setTokensPage] = useState(1);

  const copyToClipboard = async (text: string, keyId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(keyId);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  const toggleTokenVisibility = (tokenId: string) => {
    setShowTokens(prev => ({
      ...prev,
      [tokenId]: !prev[tokenId]
    }));
  };

  // Load tenant metadata and personal access tokens
  const loadTenantData = useCallback(async () => {
    if (!adminToken || !tenantContext.id) return;

    try {
      setError('');
      const metadata = await dashboardApi.getTenantMetadata();
      setTenantMetadata({
        id: metadata.tenant.id,
        name: metadata.tenant.name,
        hasApiKey: metadata.apiKeyActive,
        apiKeyActive: metadata.apiKeyActive,
        apiKeyCreatedAt: metadata.apiKeyCreatedAt,
        apiKeyExpiresAt: metadata.apiKeyExpiresAt,
        apiKeyRevokedAt: metadata.apiKeyRevokedAt,
      });

      const tokens = await dashboardApi.listPersonalAccessTokens();
      setPersonalAccessTokens(tokens.tokens || []);
    } catch (err) {
      console.error('Failed to load tenant data:', err);
      setError('Failed to load tenant data');
    }
  }, [adminToken, tenantContext.id]);

  // Load data on mount and when dependencies change
  useEffect(() => {
    if (adminToken && tenantContext.id) {
      loadTenantData();
    }
  }, [adminToken, tenantContext.id, loadTenantData]);

  // Handle tenant API key generation
  const handleGenerateTenantApiKey = async () => {
    if (!tenantContext.id) {
      setTenantApiKeyError('No tenant selected');
      return;
    }

    setIssuingTenantApiKey(true);
    setTenantApiKeyError('');
    setIssuedTenantApiKey('');

    try {
      const response = await dashboardApi.generateTenantApiKey();
      setIssuedTenantApiKey(response.apiKey);
      await loadTenantData(); // Refresh metadata
    } catch (err) {
      console.error('Failed to generate tenant API key:', err);
      setTenantApiKeyError(err instanceof Error ? err.message : 'Failed to generate API key');
    } finally {
      setIssuingTenantApiKey(false);
    }
  };

  // Handle tenant API key revocation
  const handleRevokeTenantApiKey = async () => {
    if (!tenantContext.id) {
      setRevokeTenantApiKeyError('No tenant selected');
      return;
    }

    setRevokingTenantApiKey(true);
    setRevokeTenantApiKeyError('');

    try {
      await dashboardApi.revokeTenantApiKey();
      await loadTenantData(); // Refresh metadata
    } catch (err) {
      console.error('Failed to revoke tenant API key:', err);
      setRevokeTenantApiKeyError(err instanceof Error ? err.message : 'Failed to revoke API key');
    } finally {
      setRevokingTenantApiKey(false);
    }
  };

  // Handle opening token creation modal
  const handleOpenTokenModal = () => {
    setShowTokenModal(true);
    setTokenName('');
    setPersonalAccessTokenError('');
  };

  // Handle personal access token generation
  const handleGeneratePersonalAccessToken = async () => {
    if (!tenantContext.id) {
      setPersonalAccessTokenError('No tenant selected');
      return;
    }

    if (!tokenName.trim()) {
      setPersonalAccessTokenError('Please enter a token name');
      return;
    }

    setIssuingPersonalAccessToken(true);
    setPersonalAccessTokenError('');
    setIssuedPersonalAccessToken(null);

    try {
      const response = await dashboardApi.createPersonalAccessToken({
        label: tokenName.trim()
      });
      console.log('Token creation response:', response);
      setIssuedPersonalAccessToken(response);
      setShowTokenModal(false);
      setTokenName('');
      await loadTenantData(); // Refresh tokens
    } catch (err) {
      console.error('Failed to generate personal access token:', err);
      setPersonalAccessTokenError(err instanceof Error ? err.message : 'Failed to generate token');
    } finally {
      setIssuingPersonalAccessToken(false);
    }
  };

  // Handle personal access token revocation
  const handleRevokePersonalAccessToken = async (tokenId: string) => {
    setRevokingPersonalAccessTokenId(tokenId);
    setRevokePersonalAccessTokenError('');

    try {
      await dashboardApi.revokePersonalAccessToken(tokenId);
      await loadTenantData(); // Refresh tokens
    } catch (err) {
      console.error('Failed to revoke personal access token:', err);
      setRevokePersonalAccessTokenError(err instanceof Error ? err.message : 'Failed to revoke token');
    } finally {
      setRevokingPersonalAccessTokenId('');
    }
  };

  // Handle logout
  const handleLogout = useCallback(() => {
    clearAdminTokenCookie();
    setAdminToken('');
    setTenantContext({ id: '', name: '' });
    setTenantMetadata({
      id: '',
      name: '',
      hasApiKey: false,
      apiKeyActive: false,
      apiKeyCreatedAt: '',
      apiKeyExpiresAt: '',
      apiKeyRevokedAt: '',
    });
    setPersonalAccessTokens([]);
    setIssuedTenantApiKey('');
    setIssuedPersonalAccessToken(null);
  }, []);

  const resolvedTenantId = tenantContext.id;
  const resolvedTenantName = tenantContext.name;

  return (
    <DashboardLayout tenantId={resolvedTenantId} tenantName={resolvedTenantName} onLogout={handleLogout}>
      <div className="min-h-screen bg-gradient-to-br from-gray-950 via-gray-900 to-gray-950">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          
          {/* Header */}
          <div className="mb-8">
            <div className="text-center mb-8">
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-purple-600 to-blue-600 flex items-center justify-center mx-auto mb-6 shadow-lg shadow-purple-500/25">
                <Key className="w-8 h-8 text-white" />
              </div>
              <h1 className="text-4xl md:text-5xl font-bold bg-gradient-to-r from-white via-gray-100 to-gray-300 bg-clip-text text-transparent mb-4">
                API Keys
              </h1>
              <p className="text-xl text-gray-400 max-w-2xl mx-auto">
                Manage your API keys and personal access tokens for secure authentication
              </p>
            </div>
          </div>

          {/* Tenant Info */}
          {tenantMetadata.id && (
            <div className="mb-8 bg-white/5 backdrop-blur-sm border border-white/10 rounded-2xl p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-500 to-emerald-600 flex items-center justify-center">
                  <Shield className="w-4 h-4 text-white" />
                </div>
                <h2 className="text-lg font-semibold text-white">Tenant Information</h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <span className="text-sm text-gray-400">Tenant ID</span>
                  <p className="text-white font-mono text-sm">{tenantMetadata.id}</p>
                </div>
                <div>
                  <span className="text-sm text-gray-400">Tenant Name</span>
                  <p className="text-white font-medium">{tenantMetadata.name}</p>
                </div>
              </div>
            </div>
          )}

          {/* Error Messages */}
          {error && (
            <div className="mb-8 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-xl">
              {error}
            </div>
          )}

          {tenantApiKeyError && (
            <div className="mb-8 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-xl">
              {tenantApiKeyError}
            </div>
          )}

          {personalAccessTokenError && (
            <div className="mb-8 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-xl">
              {personalAccessTokenError}
            </div>
          )}

          {/* Success Messages */}
          {issuedTenantApiKey && (
            <div className="mb-8 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-4 py-3 rounded-xl">
              <div className="flex items-center justify-between">
                <span>API key generated successfully!</span>
                <button
                  onClick={() => copyToClipboard(issuedTenantApiKey, 'new-api-key')}
                  className="text-emerald-400 hover:text-emerald-300 transition-colors"
                >
                  {copiedKey === 'new-api-key' ? (
                    <CheckCircle className="w-4 h-4" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
              <code className="block mt-2 text-sm font-mono bg-gray-900/50 p-2 rounded">
                {issuedTenantApiKey}
              </code>
            </div>
          )}


          {/* Generate Tenant API Key Section */}
          <div className="mb-8">
            <div className="bg-white/5 backdrop-blur-sm border border-white/10 rounded-2xl p-6">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-500 to-purple-600 flex items-center justify-center">
                  <Key className="w-4 h-4 text-white" />
                </div>
                <h2 className="text-xl font-semibold text-white">Generate tenant API key</h2>
              </div>
              
              <p className="text-gray-400 mb-6 leading-relaxed">
                Create a tenant API key to let the SDK authenticate when registering and issuing certificates. 
                If a key already exists, generating a new one will rotate it.
              </p>

              <div className="flex flex-wrap gap-3 mb-6">
                <button
                  onClick={handleGenerateTenantApiKey}
                  disabled={issuingTenantApiKey}
                  className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-purple-600 to-purple-700 hover:from-purple-700 hover:to-purple-800 disabled:from-gray-600 disabled:to-gray-700 disabled:cursor-not-allowed text-white rounded-xl text-sm font-semibold transition-all duration-200 shadow-lg hover:shadow-purple-500/25 transform hover:scale-105"
                >
                  {issuingTenantApiKey ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RotateCcw className="w-4 h-4" />
                  )}
                  {issuingTenantApiKey ? 'Generating...' : 'Rotate API key'}
                </button>
                {tenantMetadata.apiKeyActive && (
                  <button
                    onClick={handleRevokeTenantApiKey}
                    disabled={revokingTenantApiKey}
                    className="flex items-center gap-2 px-4 py-2.5 bg-red-600/80 hover:bg-red-600 disabled:bg-gray-600 disabled:cursor-not-allowed text-white rounded-xl text-sm font-semibold transition-all duration-200"
                  >
                    {revokingTenantApiKey ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                    {revokingTenantApiKey ? 'Revoking...' : 'Revoke API key'}
                  </button>
                )}
              </div>

              {tenantMetadata.apiKeyActive && tenantMetadata.apiKeyCreatedAt && (
                <div className="bg-gray-900/50 rounded-xl p-4 border border-gray-800/50">
                  <div className="flex items-center gap-2 mb-2">
                    <Calendar className="w-4 h-4 text-gray-400" />
                    <span className="text-sm text-gray-400">Last issued</span>
                  </div>
                  <p className="text-white font-medium">
                    {new Date(tenantMetadata.apiKeyCreatedAt).toLocaleString()}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Shell Snippet Section */}
          <div className="mb-8">
            <div className="bg-white/5 backdrop-blur-sm border border-white/10 rounded-2xl p-6">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-orange-500 to-orange-600 flex items-center justify-center">
                  <Terminal className="w-4 h-4 text-white" />
                </div>
                <h2 className="text-xl font-semibold text-white">Shell Snippet</h2>
              </div>
              
              <p className="text-gray-400 mb-6 leading-relaxed">
                Use these environment variables to set up your development environment and register agents.
              </p>

              <div className="relative">
                {/* Terminal Header */}
                <div className="flex items-center justify-between bg-gray-800 rounded-t-xl px-4 py-3 border-b border-gray-700">
                  <div className="flex items-center gap-2">
                    <div className="flex gap-1.5">
                      <div className="w-3 h-3 rounded-full bg-red-500"></div>
                      <div className="w-3 h-3 rounded-full bg-yellow-500"></div>
                      <div className="w-3 h-3 rounded-full bg-green-500"></div>
                    </div>
                    <span className="text-xs text-gray-400 ml-2">Terminal</span>
                  </div>
                  <button
                    onClick={() => copyToClipboard(`cd partner-sdk
export BASE_URL=http://localhost:3000
export TENANT_ID=${tenantMetadata.id || 'your-tenant-id'}
# export TENANT_API_KEY=<existing-tenant-api-key>
export AGENT_ID=patient-agent
# export AGENT_PRIVATE_KEY_B64URL=<agent-private-key>
npx tsx register-agent.ts`, 'shell-snippet')}
                    className="text-gray-400 hover:text-white transition-colors flex items-center gap-1"
                  >
                    {copiedKey === 'shell-snippet' ? (
                      <>
                        <CheckCircle className="w-3 h-3 text-emerald-400" />
                        <span className="text-xs text-emerald-400">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span className="text-xs">Copy</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Terminal Body */}
                <div className="bg-gray-950 rounded-b-xl p-4 border border-gray-800 border-t-0">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-300 text-sm">cd partner-sdk</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-300 text-sm">export BASE_URL=http://localhost:3000</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-300 text-sm">export TENANT_ID=</span>
                      <span className="text-purple-400 text-sm font-mono">{tenantMetadata.id || 'your-tenant-id'}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-500 text-sm"># export TENANT_API_KEY=&lt;existing-tenant-api-key&gt;</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-300 text-sm">export AGENT_ID=</span>
                      <span className="text-blue-400 text-sm">patient-agent</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-500 text-sm"># export AGENT_PRIVATE_KEY_B64URL=&lt;agent-private-key&gt;</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-green-400 text-sm">$</span>
                      <span className="text-gray-300 text-sm">npx tsx register-agent.ts</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Personal Access Tokens Section */}
          <div className="mb-8">
            <div className="bg-white/5 backdrop-blur-sm border border-white/10 rounded-2xl p-6">
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-blue-600 flex items-center justify-center">
                    <Shield className="w-4 h-4 text-white" />
                  </div>
                  <h2 className="text-xl font-semibold text-white">Create a personal access token</h2>
                </div>
                <button
                  onClick={handleOpenTokenModal}
                  className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white rounded-xl text-sm font-semibold transition-all duration-200 shadow-lg hover:shadow-blue-500/25 transform hover:scale-105"
                >
                  <Plus className="w-4 h-4" />
                  Create personal access token
                </button>
              </div>
              
              <p className="text-gray-400 mb-6 leading-relaxed">
                Short-lived tokens let you authenticate the CLI without sharing your tenant API key. 
                Each token is shown only once and automatically expires. For security, only the token prefix is displayed for existing tokens.
              </p>

              <div className="mb-6">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-white">{personalAccessTokens.length} active tokens</span>
                </div>
              </div>

              {/* New Token Success Message */}
              {issuedPersonalAccessToken && (
                <div className="mb-6 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-4 py-3 rounded-xl">
                  <div className="flex items-center justify-between mb-4">
                    <span className="font-medium">Personal access token generated successfully!</span>
                  </div>
                  
                  {/* Token Name */}
                  <div className="mb-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">Token Name</p>
                    <p className="text-sm font-medium text-white">{issuedPersonalAccessToken.name}</p>
                  </div>

                  {/* Full Token */}
                  <div className="flex items-start justify-between gap-3 rounded-lg border border-gray-800 bg-gray-950 px-4 py-3 mb-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">New personal access token</p>
                      <p className="break-all font-mono text-sm text-emerald-300">
                        {issuedPersonalAccessToken.personal_access_token}
                      </p>
                    </div>
                    <button
                      onClick={() => copyToClipboard(issuedPersonalAccessToken.personal_access_token, 'new-pat')}
                      className="text-gray-400 hover:text-emerald-300 transition-colors flex-shrink-0"
                    >
                      {copiedKey === 'new-pat' ? (
                        <CheckCircle className="w-4 h-4" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  <div className="p-2 bg-yellow-500/10 border border-yellow-500/20 rounded text-xs text-yellow-300">
                    ⚠️ Copy this token now. You won't be able to retrieve it later.
                  </div>
                </div>
              )}

              {/* Recent Tokens */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-white">Recent tokens</h3>
                  {personalAccessTokens.length > 3 && (
                    <button
                      onClick={() => {
                        setShowAllTokens(!showAllTokens);
                        setTokensPage(1); // Reset to first page
                      }}
                      className="text-sm text-blue-400 hover:text-blue-300 transition-colors"
                    >
                      {showAllTokens ? 'Show less' : `Show all (${personalAccessTokens.length})`}
                    </button>
                  )}
                </div>
                
                {personalAccessTokens.length === 0 ? (
                  <div className="text-center py-8 text-gray-500">
                    <Shield className="w-12 h-12 mx-auto mb-4 opacity-50" />
                    <p>No personal access tokens created yet</p>
                    <p className="text-sm">Create your first token to get started</p>
                  </div>
                ) : (
                  <>
                    <div className="space-y-3">
                      {(showAllTokens 
                        ? personalAccessTokens.slice((tokensPage - 1) * 10, tokensPage * 10)
                        : personalAccessTokens.slice(0, 3)
                      ).map((token) => (
                        <div key={token.id} className="bg-gray-900/50 rounded-xl p-3 border border-gray-800/50 hover:border-gray-700/50 transition-colors">
                          <div className="flex items-center justify-between">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-3 mb-1">
                                <h4 className="font-medium text-white truncate">{token.name}</h4>
                                <code className="text-xs font-mono text-gray-400 bg-gray-800/50 px-2 py-1 rounded">
                                  {`${(token.prefix || '').substring(0, 8)}••••`}
                                </code>
                              </div>
                              <div className="flex items-center gap-2">
                                <Calendar className="w-3 h-3 text-gray-500" />
                                <span className="text-xs text-gray-500">
                                  Expires {token.expiresAt ? new Date(token.expiresAt).toLocaleDateString() : 'Never'}
                                </span>
                              </div>
                            </div>
                            <button
                              onClick={() => handleRevokePersonalAccessToken(token.id)}
                              disabled={revokingPersonalAccessTokenId === token.id}
                              className="flex items-center gap-1 px-2 py-1 bg-red-600/80 hover:bg-red-600 disabled:bg-gray-600 disabled:cursor-not-allowed text-white rounded text-xs font-medium transition-colors"
                            >
                              {revokingPersonalAccessTokenId === token.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Trash2 className="w-3 h-3" />
                              )}
                              {revokingPersonalAccessTokenId === token.id ? 'Revoking...' : 'Revoke'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Pagination for expanded view */}
                    {showAllTokens && personalAccessTokens.length > 10 && (
                      <div className="flex items-center justify-between pt-4 border-t border-gray-800/50">
                        <div className="text-sm text-gray-400">
                          Showing {((tokensPage - 1) * 10) + 1}-{Math.min(tokensPage * 10, personalAccessTokens.length)} of {personalAccessTokens.length} tokens
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setTokensPage(prev => Math.max(1, prev - 1))}
                            disabled={tokensPage === 1}
                            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 disabled:bg-gray-900 disabled:cursor-not-allowed text-white rounded text-sm transition-colors"
                          >
                            Previous
                          </button>
                          <span className="text-sm text-gray-400">
                            Page {tokensPage} of {Math.ceil(personalAccessTokens.length / 10)}
                          </span>
                          <button
                            onClick={() => setTokensPage(prev => Math.min(Math.ceil(personalAccessTokens.length / 10), prev + 1))}
                            disabled={tokensPage >= Math.ceil(personalAccessTokens.length / 10)}
                            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 disabled:bg-gray-900 disabled:cursor-not-allowed text-white rounded text-sm transition-colors"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Token Creation Modal */}
      {showTokenModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-gray-900 border border-gray-800 rounded-2xl p-6 w-full max-w-md">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-blue-600 flex items-center justify-center">
                <Plus className="w-4 h-4 text-white" />
              </div>
              <h3 className="text-lg font-semibold text-white">Create Personal Access Token</h3>
            </div>
            
            <div className="mb-6">
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Token Name
              </label>
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="Enter a name for this token"
                className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                autoFocus
              />
            </div>

            {personalAccessTokenError && (
              <div className="mb-4 bg-red-500/10 border border-red-500/20 text-red-400 px-3 py-2 rounded-lg text-sm">
                {personalAccessTokenError}
              </div>
            )}

            <div className="flex gap-3">
              <button
                onClick={() => {
                  setShowTokenModal(false);
                  setTokenName('');
                  setPersonalAccessTokenError('');
                }}
                className="flex-1 px-4 py-2 bg-gray-800 hover:bg-gray-700 text-white rounded-lg text-sm font-medium transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleGeneratePersonalAccessToken}
                disabled={issuingPersonalAccessToken || !tokenName.trim()}
                className="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 disabled:cursor-not-allowed text-white rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2"
              >
                {issuingPersonalAccessToken ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Creating...
                  </>
                ) : (
                  'Create Token'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
};

export default ApiPage;
