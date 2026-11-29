const FeatureCard = ({
  icon: Icon,
  title,
  description,
  items,
  iconColor,
  className = '',
  style,
  isVisible,
  isExpanded = false,
  isActive = false,
}) => {
  return (
    <div
      className={`group relative flex h-full flex-col overflow-hidden rounded-3xl border p-8 transition-all duration-700 ${
        isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
      } ${isExpanded ? 'md:row-span-2 lg:scale-100' : 'md:row-span-1 lg:scale-[0.97] lg:opacity-70'} ${
        isActive
          ? 'border-gp-primary/70 bg-gp-surface/95 shadow-[0_45px_140px_-70px_rgba(58,140,255,0.75)]'
          : 'border-gp-neutral-border bg-gp-surface/70'
      } hover:border-gp-primary/60 hover:bg-gp-surface/90 ${className}`}
      style={style}
    >
      <div className="relative">
        <div className="mb-6 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-white/5 transition-all duration-300 group-hover:border-white/25 group-hover:bg-white/10">
          <Icon className={`h-7 w-7 transition-colors duration-300 ${isActive ? 'text-gp-primary' : iconColor}`} />
        </div>
        <h3 className="mb-3 text-2xl font-semibold text-white">{title}</h3>
        <p className="leading-relaxed text-white/70">{description}</p>
        {items ? (
          <ul aria-label={title} className="mt-4 space-y-2 text-white/70">
            {items.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span aria-hidden="true" className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-white/60" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
};

export default FeatureCard;
