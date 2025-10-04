const GatewayBox = ({ activeDemo, demoStates }) => {
  return (
    <div className="w-72 bg-gray-950 border border-purple-500/30 rounded-xl p-4 relative z-10">
      <div className="text-center font-semibold mb-3 bg-gradient-to-r from-purple-400 to-blue-400 bg-clip-text text-transparent">Conduit Gateway</div>
      <div className="grid grid-cols-2 gap-2 mb-3">
        <div className="bg-orange-500/10 border border-orange-500/30 rounded px-2 py-1 text-center text-xs text-orange-400 font-semibold">AUTH</div>
        <div className="bg-blue-500/10 border border-blue-500/30 rounded px-2 py-1 text-center text-xs text-blue-400 font-semibold">POLICY</div>
        <div className="bg-green-500/10 border border-green-500/30 rounded px-2 py-1 text-center text-xs text-green-400 font-semibold">APPROVAL</div>
        <div className="bg-purple-500/10 border border-purple-500/30 rounded px-2 py-1 text-center text-xs text-purple-400 font-semibold">AUDIT</div>
      </div>
      <div className={`${demoStates[activeDemo].bgColor} border ${activeDemo === 'allow' ? 'border-green-500/50' : activeDemo === 'deny' ? 'border-red-500/50' : 'border-yellow-500/50'} rounded-xl p-3`}>
        <div className={`font-semibold text-sm ${demoStates[activeDemo].color}`}>{demoStates[activeDemo].message}</div>
      </div>
    </div>
  );
};

export default GatewayBox;
