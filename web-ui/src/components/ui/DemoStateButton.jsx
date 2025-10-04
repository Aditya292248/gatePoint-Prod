const DemoStateButton = ({ 
  state, 
  isActive, 
  onClick 
}) => {
  return (
    <button 
      onClick={onClick} 
      className={`p-4 rounded-lg border transition-all ${isActive ? 'border-purple-500 bg-purple-500/10' : 'border-gray-800 bg-gray-900'}`}
    >
      <span className="capitalize font-semibold">{state.status}</span>
    </button>
  );
};

export default DemoStateButton;
