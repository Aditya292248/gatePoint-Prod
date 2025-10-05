const CodeExampleSection = ({ isVisible }) => {
  return (
    <section 
      id="code" 
      className={`py-24 px-4 bg-gradient-to-b from-gray-950 to-gray-900 scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="max-w-5xl mx-auto">
        <div className="text-center mb-12">
          <h2 className="text-4xl font-bold mb-3">Secure in <span className="text-purple-400">3 Steps</span></h2>
          <p className="text-sm text-gray-400 max-w-2xl mx-auto">Stand up an approval-ready agent by instantiating the SDK, letting it register, and invoking your first tool.</p>
        </div>
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-3 bg-gray-950 border-b border-gray-800">
            <div className="flex gap-2">
              <div className="w-3 h-3 rounded-full bg-red-500" />
              <div className="w-3 h-3 rounded-full bg-yellow-500" />
              <div className="w-3 h-3 rounded-full bg-green-500" />
            </div>
            <span className="text-sm text-gray-500 ml-4">index.ts</span>
          </div>
          <pre className="p-6 text-sm font-mono overflow-x-auto">
            <code>
              <span className="text-purple-400">import</span> &#123; <span className="text-blue-300">ConduitAgent</span> &#125; <span className="text-purple-400">from</span> <span className="text-green-400">'@conduit/partner-sdk'</span>;{'\n\n'}
              <span className="text-purple-400">const</span> <span className="text-blue-300">agent</span> = <span className="text-purple-400">new</span> <span className="text-yellow-300">ConduitAgent</span>(&#123;{'\n'}
              {'  '}<span className="text-blue-300">baseUrl</span>: <span className="text-green-400">'http://localhost:3000'</span>,{'\n'}
              {'  '}<span className="text-blue-300">tenantId</span>: <span className="text-green-400">'conduit-tenant'</span>,{'\n'}
              {'  '}<span className="text-blue-300">agentId</span>: <span className="text-green-400">'status-bot'</span>,{'\n'}
              {'  '}<span className="text-blue-300">tenantApiKey</span>: <span className="text-green-400">'sk_tenant_***'</span>,{'\n'}
              {'  '}<span className="text-blue-300">agentPrivateKey</span>: <span className="text-green-400">'agent_private_key_b64'</span>{'\n'}
              &#125;);{'\n'}
              <span className="text-purple-400">await</span> <span className="text-blue-300">agent</span>.<span className="text-yellow-300">ready</span>();{'\n\n'}
              <span className="text-purple-400">const</span> <span className="text-blue-300">result</span> = <span className="text-purple-400">await</span> <span className="text-blue-300">agent</span>.<span className="text-yellow-300">invokeTool</span>(<span className="text-green-400">'web_search'</span>);
            </code>
          </pre>
        </div>
      </div>
    </section>
  );
};

export default CodeExampleSection;
