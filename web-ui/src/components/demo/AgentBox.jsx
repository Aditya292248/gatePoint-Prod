import { Code } from 'lucide-react';

const AgentBox = () => {
  return (
    <div className="w-56 bg-gray-950 border border-gray-800 rounded-xl p-4 relative z-10">
      <div className="text-center font-semibold mb-3">AI Agent</div>
      <div className="bg-gradient-to-br from-blue-600 to-blue-800 rounded-xl p-6 flex items-center justify-center">
        <Code className="w-12 h-12 text-white" />
      </div>
    </div>
  );
};

export default AgentBox;
