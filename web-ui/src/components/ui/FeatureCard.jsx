const FeatureCard = ({ 
  icon: Icon, 
  title, 
  description, 
  color, 
  hoverColor, 
  bgGradient 
}) => {
  return (
    <div className={`group bg-gradient-to-br from-gray-950 to-gray-900 border border-gray-800 rounded-2xl p-8 hover:scale-105 transition-all hover:shadow-2xl relative overflow-hidden ${hoverColor}`}>
      <div className={`absolute inset-0 bg-gradient-to-br ${bgGradient} to-transparent opacity-0 group-hover:opacity-100 transition-opacity`} />
      <div className="relative">
        <div className={`w-14 h-14 bg-gradient-to-br ${color} rounded-xl flex items-center justify-center mb-4 group-hover:scale-110 transition-transform`}>
          <Icon className="w-7 h-7 text-white" />
        </div>
        <h3 className="text-2xl font-bold mb-3 text-white">{title}</h3>
        <p className="text-gray-400 leading-relaxed">{description}</p>
      </div>
    </div>
  );
};

export default FeatureCard;
