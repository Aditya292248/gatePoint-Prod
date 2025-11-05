const FeatureCard = ({
  icon: Icon,
  title,
  description,
  iconColor,
  className = '',
  style,
  isVisible
}) => {
  return (
    <div
      className={`group relative overflow-hidden rounded-3xl border border-gp-neutral-border bg-gp-surface/80 p-8 transition-all duration-500 hover:-translate-y-1 hover:border-white/25 hover:shadow-[0_35px_90px_-50px_rgba(0,0,0,0.8)] ${
        isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
      } ${className}`}
      style={style}
    >
      <div className="relative">
        <div className="mb-6 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-white/5 transition-all duration-300 group-hover:bg-white/10">
          <Icon className={`h-7 w-7 transition-colors duration-300 ${iconColor}`} />
        </div>
        <h3 className="mb-3 text-2xl font-semibold text-white">{title}</h3>
        <p className="leading-relaxed text-white/70">{description}</p>
      </div>
    </div>
  );
};

export default FeatureCard;
