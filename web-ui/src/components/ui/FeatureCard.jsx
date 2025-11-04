const FeatureCard = ({
  icon: Icon,
  title,
  description,
  accent,
  iconColor
}) => {
  return (
    <div className="group relative overflow-hidden rounded-3xl border border-gp-muted/70 bg-[#0e0e0e]/95 p-8 transition-all duration-300 hover:-translate-y-1 hover:border-gp-primary/45 hover:shadow-[0_35px_90px_-50px_rgba(58,140,255,0.85)]">
      <div className={`pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100 bg-gradient-to-br ${accent} blur-xl`} />
      <div className="relative">
        <div className="mb-6 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-gp-muted/70 bg-[#070707] transition-all duration-300 group-hover:border-gp-primary/50 group-hover:bg-[#070707]/60">
          <Icon className={`h-7 w-7 transition-colors duration-300 ${iconColor} group-hover:text-gp-primary`} />
        </div>
        <h3 className="text-2xl font-semibold text-white mb-3">{title}</h3>
        <p className="text-gray-400 leading-relaxed">{description}</p>
      </div>
    </div>
  );
};

export default FeatureCard;
