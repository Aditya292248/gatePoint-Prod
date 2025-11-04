import React from 'react';
import logo from '../../assets/gatepoint-logo.png';

interface GatepointBrandProps {
  subtitle?: string;
  compact?: boolean;
  className?: string;
}

const GatepointBrand: React.FC<GatepointBrandProps> = ({ subtitle, compact = false, className }) => {
  const containerClasses = ['inline-flex items-center', compact ? 'gap-2' : 'gap-3', className]
    .filter(Boolean)
    .join(' ');

  const iconClasses = compact ? 'h-9 w-9 rounded-lg' : 'h-12 w-12 rounded-xl';
  const imageClasses = compact ? 'h-5 w-5' : 'h-7 w-7';
  const titleClasses = compact ? 'text-xl' : 'text-2xl';

  return (
    <span className={containerClasses}>
      <span className={`${iconClasses} flex items-center justify-center border border-gp-primary/40 bg-[#0e0e0e]`}>
        <img src={logo} alt="Gatepoint logo" className={imageClasses} />
      </span>
      <span className="flex flex-col leading-tight">
        <span className={`${titleClasses} font-semibold tracking-tight text-gp-primary`}>Gatepoint</span>
        {subtitle ? <span className="text-xs uppercase tracking-[0.3em] text-gray-400">{subtitle}</span> : null}
      </span>
    </span>
  );
};

export default GatepointBrand;
