const FeatureCard = ({
  icon: Icon,
  title,
  description,
  accent,
  iconColor
}) => {
  return (
    <div className="group relative overflow-hidden rounded-3xl border border-gp-muted bg-gp-surface/60 p-8 transition-all duration-300 hover:-translate-y-1 hover:border-gp-primary/40 hover:shadow-gp-glow">
      <div className={`pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100 bg-gradient-to-br ${accent}`} />
      <div className="relative">
        <div className="mb-6 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-gp-muted/70 bg-gp-background/80 transition-all duration-300 group-hover:border-gp-primary/40">
          <Icon className={`h-7 w-7 ${iconColor}`} />
        </div>
        <h3 className="text-2xl font-semibold text-white mb-3">{title}</h3>
        <p className="text-gray-400 leading-relaxed">{description}</p>
      </div>
    </div>
  );
};

export default FeatureCard;
