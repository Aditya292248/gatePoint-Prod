import React from 'react';
import logo from '../../assets/gatepoint-logo.png';

/** The logo and wordmark heading the consent screen and the demo welcome page. */
const GatepointBrand: React.FC = () => (
  <span className="inline-flex items-center gap-2.5">
    <img src={logo} alt="Gatepoint logo" className="h-9 w-9 object-contain" />
    <span className="text-xl font-semibold leading-tight tracking-tight text-gp-primary">Gatepoint</span>
  </span>
);

export default GatepointBrand;
