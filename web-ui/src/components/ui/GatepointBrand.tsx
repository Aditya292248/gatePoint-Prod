import React from 'react';
import logo from '../../assets/gatepoint-logo.png';

interface GatepointBrandProps {
  subtitle?: string;
  compact?: boolean;
  className?: string;
}

const GatepointBrand: React.FC<GatepointBrandProps> = ({ subtitle, compact = false, className }) => {
  const containerClasses = ['inline-flex items-center', compact ? 'gap-2.5' : 'gap-3.5', className]
    .filter(Boolean)
    .join(' ');

  const imageClasses = compact ? 'h-9 w-9' : 'h-11 w-11';
  const titleClasses = compact ? 'text-xl' : 'text-2xl';

  return (
    <span className={containerClasses}>
      <img src={logo} alt="Gatepoint logo" className={`${imageClasses} object-contain`} />
      <span className="flex flex-col leading-tight text-gp-fg-1">
        <span className={`${titleClasses} font-semibold tracking-tight text-gp-primary`}>Gatepoint</span>
        {subtitle ? <span className="text-[11px] uppercase tracking-[0.3em] text-gray-400">{subtitle}</span> : null}
      </span>
    </span>
  );
};

export default GatepointBrand;
