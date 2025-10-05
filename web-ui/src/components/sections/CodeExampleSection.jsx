const CodeExampleSection = ({ isVisible }) => {
  return (
    <section 
      id="code" 
      className={`py-24 px-4 bg-gradient-to-b from-gray-950 to-gray-900 scroll-mt-20 transition-all duration-1000 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10'}`}
    >
      <div className="max-w-5xl mx-auto">
        <div className="text-center mb-12">
          <h2 className="text-4xl font-bold mb-4">Secure in <span className="text-purple-400">5 Lines</span></h2>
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
              <span className="text-purple-400">const</span> <span className="text-blue-300">keyPair</span> = <span className="text-purple-400">await</span> <span className="text-yellow-300">generateEd25519KeyPair</span>();{'\n\n'}
              <span className="text-purple-400">const</span> <span className="text-blue-300">client</span> = <span className="text-purple-400">new</span> <span className="text-yellow-300">ConduitClient</span>(&#123;{'\n'}
              {'  '}<span className="text-blue-300">baseUrl</span>: <span className="text-green-400">'http://localhost:3000'</span>,{'\n'}
              {'  '}<span className="text-blue-300">tenantId</span>: <span className="text-green-400">'conduit-tenant'</span>,{'\n'}
              {'  '}<span className="text-blue-300">agentPrivateKey</span>: <span className="text-blue-300">keyPair</span>.<span className="text-blue-300">privateKeyB64Url</span>{'\n'}
              &#125;);{'\n\n'}
              <span className="text-purple-400">await</span> <span className="text-blue-300">client</span>.<span className="text-yellow-300">registerAgent</span>();{'\n\n'}
              <span className="text-purple-400">const</span> <span className="text-blue-300">result</span> = <span className="text-purple-400">await</span> <span className="text-blue-300">client</span>.<span className="text-yellow-300">callTool</span>(&#123;{'\n'}
              {'  '}<span className="text-blue-300">tool_id</span>: <span className="text-green-400">'web_search'</span>{'\n'}
              &#125;);
            </code>
          </pre>
        </div>
      </div>
    </section>
  );
};

export default CodeExampleSection;
