import React, { useState } from 'react';
import { 
  BookOpen, 
  Code, 
  Shield, 
  Settings,
  ChevronRight,
  ChevronDown,
  FileText,
  Play,
  AlertTriangle,
  Search,
  Copy
} from 'lucide-react';
import Navbar from '../components/layout/Navbar';
import AppIcon from '../components/ui/AppIcon';

const DocsPage = () => {
  const [activeSection, setActiveSection] = useState<string>('getting-started');
  const [searchQuery, setSearchQuery] = useState('');

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const navigationItems = [
    {
      category: 'Get started',
      items: [
        { id: 'getting-started', title: 'Overview', icon: Play },
        { id: 'installation', title: 'Installation', icon: Settings },
        { id: 'quick-start', title: 'Quick Start', icon: Code }
      ]
    },
    {
      category: 'Core concepts',
      items: [
        { id: 'partner-sdk', title: 'Partner SDK', icon: Code },
        { id: 'policy-management', title: 'AI Policy Builder', icon: Shield },
        { id: 'security', title: 'Security', icon: Shield },
        { id: 'examples', title: 'Examples', icon: FileText }
      ]
    },
    {
      category: 'Resources',
      items: [
        { id: 'testing', title: 'Testing', icon: Settings },
        { id: 'api-reference', title: 'API Reference', icon: FileText }
      ]
    }
  ];

  const getActiveContent = () => {
    switch (activeSection) {
             case 'getting-started':
               return (
                 <div className="space-y-8">
                   <div>
                     <h2 className="text-3xl font-bold text-white mb-4">Gatepoint Platform</h2>
                     <p className="text-gray-300 text-lg leading-relaxed">
                       Build and deploy secure AI agents with Gatepoint's trust gateway. 
                       From quick setup to advanced policy management, get everything you need to integrate with confidence.
                     </p>
                   </div>

                   {/* Animated Architecture Diagram */}
                   <div className="relative bg-gradient-to-r from-[#0e0e0e] to-[#1a1a1a] rounded-xl p-8 overflow-hidden">
                     <div className="flex items-center justify-between">
                       {/* Your AI App */}
                       <div className="flex flex-col items-center space-y-4">
                         <div className="bg-gradient-to-br from-gray-700 to-[#1a1a1a] p-4 rounded-xl shadow-lg border border-[#2e2e2e]">
                           <div className="w-16 h-16 bg-white/20 rounded-lg flex items-center justify-center">
                             <div className="w-8 h-8 bg-white rounded-full"></div>
                           </div>
                         </div>
                         <span className="text-white font-semibold">Your AI App</span>
                       </div>

                       {/* Animated Lines */}
                       <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                         <svg className="w-full h-full" viewBox="0 0 800 200">
                           {/* Animated flowing lines */}
                           <defs>
                             <linearGradient id="lineGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                               <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0" />
                               <stop offset="50%" stopColor="#3B82F6" stopOpacity="1" />
                               <stop offset="100%" stopColor="#06B6D4" stopOpacity="0" />
                             </linearGradient>
                             <linearGradient id="lineGradient2" x1="0%" y1="0%" x2="100%" y2="0%">
                               <stop offset="0%" stopColor="#06B6D4" stopOpacity="0" />
                               <stop offset="50%" stopColor="#8B5CF6" stopOpacity="1" />
                               <stop offset="100%" stopColor="#3B82F6" stopOpacity="0" />
                             </linearGradient>
                           </defs>
                           
                           {/* Main flowing lines */}
                           <path
                             d="M 150 100 Q 400 50 650 100"
                             stroke="url(#lineGradient)"
                             strokeWidth="3"
                             fill="none"
                             opacity="0.8"
                           >
                             <animate
                               attributeName="stroke-dasharray"
                               values="0,1000;500,500;1000,0"
                               dur="3s"
                               repeatCount="indefinite"
                             />
                           </path>
                           
                           <path
                             d="M 150 100 Q 400 150 650 100"
                             stroke="url(#lineGradient2)"
                             strokeWidth="3"
                             fill="none"
                             opacity="0.6"
                           >
                             <animate
                               attributeName="stroke-dasharray"
                               values="1000,0;500,500;0,1000"
                               dur="4s"
                               repeatCount="indefinite"
                             />
                           </path>


                           {/* Hexagonal pattern overlay */}
                           <g opacity="0.3">
                             <polygon points="400,50 420,60 420,80 400,90 380,80 380,60" fill="none" stroke="#3B82F6" strokeWidth="1">
                               <animateTransform
                                 attributeName="transform"
                                 type="rotate"
                                 values="0 400 70;360 400 70"
                                 dur="10s"
                                 repeatCount="indefinite"
                               />
                             </polygon>
                             <polygon points="400,110 420,120 420,140 400,150 380,140 380,120" fill="none" stroke="#8B5CF6" strokeWidth="1">
                               <animateTransform
                                 attributeName="transform"
                                 type="rotate"
                                 values="360 400 130;0 400 130"
                                 dur="8s"
                                 repeatCount="indefinite"
                               />
                             </polygon>
                           </g>
                         </svg>
                       </div>

                       {/* Gatepoint Gateway */}
                       <div className="flex flex-col items-center space-y-4 z-10">
                         <div className="bg-gradient-to-br from-[#1a1a1a] to-[#0e0e0e] border-2 border-[#2e2e2e] p-6 rounded-xl shadow-2xl min-w-[200px]">
                           <h3 className="text-white font-bold text-center mb-4">Gatepoint Gateway</h3>
                           <div className="grid grid-cols-2 gap-2 text-xs">
                             <div className="bg-orange-500/20 text-orange-300 px-2 py-1 rounded text-center">AUTH</div>
                             <div className="bg-[#2e2e2e]/50 text-gray-300 px-2 py-1 rounded text-center">POLICY</div>
                             <div className="bg-green-500/20 text-green-300 px-2 py-1 rounded text-center">APPROVAL</div>
                             <div className="bg-gp-primary/20 text-gp-highlight px-2 py-1 rounded text-center">AUDIT</div>
                             <div className="bg-green-500/20 text-green-300 px-2 py-1 rounded text-center col-span-2 text-center">Policy evaluated: ALLOW</div>
                           </div>
                         </div>
                       </div>

                       {/* Tools */}
                       <div className="flex flex-col items-center space-y-4">
                         <div className="grid grid-cols-3 gap-3">
                           <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center shadow-lg border border-[#2e2e2e]">
                             <AppIcon appName="gmail" className="w-6 h-6" />
                           </div>
                           <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center shadow-lg border border-[#2e2e2e]">
                             <AppIcon appName="slack" className="w-6 h-6" />
                           </div>
                           <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center shadow-lg border border-[#2e2e2e]">
                             <AppIcon appName="jira" className="w-6 h-6" />
                           </div>
                           <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center shadow-lg border border-[#2e2e2e]">
                             <AppIcon appName="salesforce" className="w-6 h-6" />
                           </div>
                           <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center shadow-lg border border-[#2e2e2e]">
                             <AppIcon appName="google-drive" className="w-6 h-6" />
                           </div>
                           <div className="w-12 h-12 bg-white rounded-lg flex items-center justify-center shadow-lg border border-[#2e2e2e]">
                             <AppIcon appName="notion" className="w-6 h-6" />
                           </div>
                         </div>
                         <span className="text-white font-semibold text-center">Tools</span>
                       </div>
                     </div>
                   </div>

                   {/* AI Agent Protection Layer Animation */}
                   <div className="relative bg-gradient-to-br from-[#0e0e0e] via-gray-800 to-[#0e0e0e] rounded-xl p-8 overflow-hidden mt-8 border border-[#2e2e2e]">
                     {/* Animated background grid */}
                     <div className="absolute inset-0 opacity-10">
                       <div className="absolute inset-0" style={{
                         backgroundImage: `
                           linear-gradient(rgba(139, 92, 246, 0.1) 1px, transparent 1px),
                           linear-gradient(90deg, rgba(139, 92, 246, 0.1) 1px, transparent 1px)
                         `,
                         backgroundSize: '50px 50px',
                         animation: 'grid-move 20s linear infinite'
                       }}></div>
                     </div>

                     <div className="relative z-10">
                       <div className="text-center mb-12">
                         <div className="inline-flex items-center gap-2 px-4 py-2 bg-[#1a1a1a]/50 border border-[#2e2e2e] rounded-full mb-4">
                           <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse"></div>
                           <span className="text-sm text-gray-300 font-medium">ACTIVE PROTECTION</span>
                         </div>
                         <h3 className="text-3xl font-bold bg-gradient-to-r from-white via-gray-200 to-gray-400 bg-clip-text text-transparent mb-4">
                           AI Agent Protection Layer
                         </h3>
                         <p className="text-gray-300 text-lg max-w-2xl mx-auto">
                           Advanced security shields protecting your AI agents from unauthorized access with multi-layered defense
                         </p>
                       </div>

                       {/* Enhanced Central Shield with Hexagonal Pattern */}
                       <div className="relative flex items-center justify-center mb-12">
                         <div className="relative">
                           {/* Outer hexagon with rotating dots */}
                           <div className="absolute inset-0 w-40 h-40">
                             <svg className="w-full h-full" viewBox="0 0 160 160">
                               <polygon points="80,10 140,50 140,110 80,150 20,110 20,50" 
                                        fill="none" 
                                        stroke="url(#hexGradient)" 
                                        strokeWidth="2"
                                        className="animate-spin"
                                        style={{animationDuration: '15s'}}>
                               </polygon>
                               <defs>
                                 <linearGradient id="hexGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                                   <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.6"/>
                                   <stop offset="50%" stopColor="#3B82F6" stopOpacity="0.8"/>
                                   <stop offset="100%" stopColor="#06B6D4" stopOpacity="0.6"/>
                                 </linearGradient>
                               </defs>
                               
                               {/* Rotating dots on hexagon */}
                               <circle cx="80" cy="10" r="3" fill="#8B5CF6" className="animate-ping">
                                 <animateTransform attributeName="transform" type="rotate" values="0 80 80;360 80 80" dur="15s" repeatCount="indefinite"/>
                               </circle>
                               <circle cx="140" cy="50" r="3" fill="#3B82F6" className="animate-ping" style={{animationDelay: '2.5s'}}>
                                 <animateTransform attributeName="transform" type="rotate" values="0 80 80;360 80 80" dur="15s" repeatCount="indefinite"/>
                               </circle>
                               <circle cx="140" cy="110" r="3" fill="#06B6D4" className="animate-ping" style={{animationDelay: '5s'}}>
                                 <animateTransform attributeName="transform" type="rotate" values="0 80 80;360 80 80" dur="15s" repeatCount="indefinite"/>
                               </circle>
                               <circle cx="80" cy="150" r="3" fill="#8B5CF6" className="animate-ping" style={{animationDelay: '7.5s'}}>
                                 <animateTransform attributeName="transform" type="rotate" values="0 80 80;360 80 80" dur="15s" repeatCount="indefinite"/>
                               </circle>
                               <circle cx="20" cy="110" r="3" fill="#3B82F6" className="animate-ping" style={{animationDelay: '10s'}}>
                                 <animateTransform attributeName="transform" type="rotate" values="0 80 80;360 80 80" dur="15s" repeatCount="indefinite"/>
                               </circle>
                               <circle cx="20" cy="50" r="3" fill="#06B6D4" className="animate-ping" style={{animationDelay: '12.5s'}}>
                                 <animateTransform attributeName="transform" type="rotate" values="0 80 80;360 80 80" dur="15s" repeatCount="indefinite"/>
                               </circle>
                             </svg>
                           </div>
                           
                           {/* Middle energy rings */}
                           <div className="absolute inset-8 w-24 h-24 border-2 border-gp-primary/40 rounded-full">
                             <div className="absolute inset-2 border border-gp-highlight/30 rounded-full animate-pulse"></div>
                             <div className="absolute inset-4 border border-[#2e2e2e] rounded-full animate-pulse" style={{animationDelay: '1s'}}></div>
                             <div className="absolute top-1 left-1/2 transform -translate-x-1/2 w-3 h-3 bg-gradient-to-r from-gp-primary to-gp-highlight rounded-full animate-ping"></div>
                           </div>

                           {/* Central shield with glow effect */}
                           <div className="relative w-20 h-20 bg-gradient-to-br from-gray-600 via-gray-700 to-[#1a1a1a] rounded-xl flex items-center justify-center shadow-2xl">
                             <div className="absolute inset-0 bg-gradient-to-br from-gray-600 via-gray-700 to-[#1a1a1a] rounded-xl blur-lg opacity-50 animate-pulse"></div>
                             <svg className="relative w-10 h-10 text-white drop-shadow-lg" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,1L3,5V11C3,16.55 6.84,21.74 12,23C17.16,21.74 21,16.55 21,11V5L12,1M12,7C13.4,7 14.8,8.6 14.8,10V11.5C15.4,11.5 16,12.4 16,13V16C16,16.6 15.6,17 15,17H9C8.4,17 8,16.6 8,16V13C8,12.4 8.4,11.5 9,11.5V10C9,8.6 10.6,7 12,7M12,8.2C11.2,8.2 10.2,9.2 10.2,10V11.5H13.8V10C13.8,9.2 12.8,8.2 12,8.2Z"/>
                             </svg>
                           </div>

                           {/* Enhanced floating security elements with trails */}
                           <div className="absolute -top-4 -right-4 w-8 h-8 bg-gradient-to-br from-green-500 to-emerald-600 rounded-full flex items-center justify-center shadow-lg animate-bounce">
                             <div className="absolute inset-0 bg-gradient-to-br from-green-500 to-emerald-600 rounded-full blur-sm opacity-50"></div>
                             <svg className="relative w-4 h-4 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M9,20.42L2.79,14.21L5.62,11.38L9,14.77L18.88,4.88L21.71,7.71L9,20.42Z"/>
                             </svg>
                           </div>
                           
                           <div className="absolute -bottom-4 -left-4 w-8 h-8 bg-gradient-to-br from-orange-500 to-red-600 rounded-full flex items-center justify-center shadow-lg animate-bounce" style={{animationDelay: '0.5s'}}>
                             <div className="absolute inset-0 bg-gradient-to-br from-orange-500 to-red-600 rounded-full blur-sm opacity-50"></div>
                             <svg className="relative w-4 h-4 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,4A8,8 0 0,1 20,12A8,8 0 0,1 12,20A8,8 0 0,1 4,12A8,8 0 0,1 12,4M12,6A6,6 0 0,0 6,12A6,6 0 0,0 12,18A6,6 0 0,0 18,12A6,6 0 0,0 12,6M12,8A4,4 0 0,1 16,12A4,4 0 0,1 12,16A4,4 0 0,1 8,12A4,4 0 0,1 12,8Z"/>
                             </svg>
                           </div>
                           
                           <div className="absolute top-1/2 -left-6 w-6 h-6 bg-gradient-to-br from-gp-highlight to-gp-primary rounded-full flex items-center justify-center shadow-lg animate-bounce" style={{animationDelay: '1s'}}>
                             <div className="absolute inset-0 bg-gradient-to-br from-gp-highlight to-gp-primary rounded-full blur-sm opacity-50"></div>
                             <svg className="relative w-3 h-3 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,2A2,2 0 0,1 14,4C14,4.74 13.6,5.39 13,5.73V7H14A7,7 0 0,1 21,14H22A1,1 0 0,1 23,15V18A1,1 0 0,1 22,19H21V20A2,2 0 0,1 19,22H5A2,2 0 0,1 3,20V19H2A1,1 0 0,1 1,18V15A1,1 0 0,1 2,14H3A7,7 0 0,1 10,7H11V5.73C10.4,5.39 10,4.74 10,4A2,2 0 0,1 12,2M7.5,13A2.5,2.5 0 0,0 5,15.5A2.5,2.5 0 0,0 7.5,18A2.5,2.5 0 0,0 10,15.5A2.5,2.5 0 0,0 7.5,13M16.5,13A2.5,2.5 0 0,0 14,15.5A2.5,2.5 0 0,0 16.5,18A2.5,2.5 0 0,0 19,15.5A2.5,2.5 0 0,0 16.5,13Z"/>
                             </svg>
                           </div>
                           
                           <div className="absolute top-1/2 -right-6 w-6 h-6 bg-gradient-to-br from-gray-600 to-gray-700 rounded-full flex items-center justify-center shadow-lg animate-bounce" style={{animationDelay: '1.5s'}}>
                             <div className="absolute inset-0 bg-gradient-to-br from-gray-600 to-gray-700 rounded-full blur-sm opacity-50"></div>
                             <svg className="relative w-3 h-3 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,1L9,9L1,12L9,15L12,23L15,15L23,12L15,9L12,1Z"/>
                             </svg>
                           </div>
                         </div>
                       </div>

                       {/* Enhanced Protection Features with hover effects */}
                       <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                         <div className="group text-center p-6 rounded-xl bg-gradient-to-br from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-green-500/20 hover:border-green-500/40 transition-all duration-300 hover:scale-105 hover:shadow-lg hover:shadow-green-500/20">
                           <div className="relative w-16 h-16 bg-gradient-to-br from-green-500 to-emerald-600 rounded-xl flex items-center justify-center mx-auto mb-4 shadow-lg group-hover:shadow-green-500/30 transition-all duration-300">
                             <div className="absolute inset-0 bg-gradient-to-br from-green-500 to-emerald-600 rounded-xl blur-md opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                             <svg className="relative w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,1L3,5V11C3,16.55 6.84,21.74 12,23C17.16,21.74 21,16.55 21,11V5L12,1M10,17L6,13L7.41,11.59L10,14.17L16.59,7.58L18,9L10,17Z"/>
                             </svg>
                           </div>
                           <h4 className="text-white font-bold mb-3 text-lg group-hover:text-green-400 transition-colors duration-300">Cryptographic Auth</h4>
                           <p className="text-gray-300 text-sm leading-relaxed group-hover:text-gray-200 transition-colors duration-300">
                             Ed25519 signatures ensure only authorized agents can access your tools with military-grade encryption
                           </p>
                           <div className="mt-3 flex items-center justify-center gap-2 text-xs text-green-400 opacity-0 group-hover:opacity-100 transition-opacity duration-300">
                             <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse"></div>
                             <span>ACTIVE PROTECTION</span>
                           </div>
                         </div>
                         
                         <div className="group text-center p-6 rounded-xl bg-gradient-to-br from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-gp-primary/25 hover:border-gp-primary/40 transition-all duration-300 hover:scale-105 hover:shadow-lg hover:shadow-gp-primary/20">
                           <div className="relative w-16 h-16 bg-gradient-to-br from-gp-primary to-gp-highlight rounded-xl flex items-center justify-center mx-auto mb-4 shadow-lg group-hover:shadow-gp-primary/30 transition-all duration-300">
                             <div className="absolute inset-0 bg-gradient-to-br from-gp-primary to-gp-highlight rounded-xl blur-md opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                             <svg className="relative w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,4A8,8 0 0,1 20,12A8,8 0 0,1 12,20A8,8 0 0,1 4,12A8,8 0 0,1 12,4M12,6A6,6 0 0,0 6,12A6,6 0 0,0 12,18A6,6 0 0,0 18,12A6,6 0 0,0 12,6M12,8A4,4 0 0,1 16,12A4,4 0 0,1 12,16A4,4 0 0,1 8,12A4,4 0 0,1 12,8Z"/>
                             </svg>
                           </div>
                           <h4 className="text-white font-bold mb-3 text-lg group-hover:text-gp-primary transition-colors duration-300">Policy Engine</h4>
                           <p className="text-gray-300 text-sm leading-relaxed group-hover:text-gray-200 transition-colors duration-300">
                             Fine-grained access control with declarative policies that adapt to your security requirements
                           </p>
                           <div className="mt-3 flex items-center justify-center gap-2 text-xs text-gp-primary opacity-0 group-hover:opacity-100 transition-opacity duration-300">
                             <div className="w-2 h-2 bg-gp-primary rounded-full animate-pulse"></div>
                             <span>REAL-TIME MONITORING</span>
                           </div>
                         </div>
                         
                         <div className="group text-center p-6 rounded-xl bg-gradient-to-br from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] hover:border-[#2e2e2e] transition-all duration-300 hover:scale-105 hover:shadow-lg hover:shadow-gray-900/50">
                           <div className="relative w-16 h-16 bg-gradient-to-br from-gray-600 to-gray-700 rounded-xl flex items-center justify-center mx-auto mb-4 shadow-lg group-hover:shadow-gray-900/50 transition-all duration-300">
                             <div className="absolute inset-0 bg-gradient-to-br from-gray-600 to-gray-700 rounded-xl blur-md opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                             <svg className="relative w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                               <path d="M12,2A2,2 0 0,1 14,4C14,4.74 13.6,5.39 13,5.73V7H14A7,7 0 0,1 21,14H22A1,1 0 0,1 23,15V18A1,1 0 0,1 22,19H21V20A2,2 0 0,1 19,22H5A2,2 0 0,1 3,20V19H2A1,1 0 0,1 1,18V15A1,1 0 0,1 2,14H3A7,7 0 0,1 10,7H11V5.73C10.4,5.39 10,4.74 10,4A2,2 0 0,1 12,2M7.5,13A2.5,2.5 0 0,0 5,15.5A2.5,2.5 0 0,0 7.5,18A2.5,2.5 0 0,0 10,15.5A2.5,2.5 0 0,0 7.5,13M16.5,13A2.5,2.5 0 0,0 14,15.5A2.5,2.5 0 0,0 16.5,18A2.5,2.5 0 0,0 19,15.5A2.5,2.5 0 0,0 16.5,13Z"/>
                             </svg>
                           </div>
                           <h4 className="text-white font-bold mb-3 text-lg group-hover:text-gray-300 transition-colors duration-300">Human Approval</h4>
                           <p className="text-gray-300 text-sm leading-relaxed group-hover:text-gray-200 transition-colors duration-300">
                             Require approval for sensitive operations with real-time notifications and instant response
                           </p>
                           <div className="mt-3 flex items-center justify-center gap-2 text-xs text-gray-300 opacity-0 group-hover:opacity-100 transition-opacity duration-300">
                             <div className="w-2 h-2 bg-gray-400 rounded-full animate-pulse"></div>
                             <span>HUMAN-IN-THE-LOOP</span>
                           </div>
                         </div>
                       </div>
                     </div>

                     {/* Enhanced background effects */}
                     <div className="absolute inset-0 pointer-events-none overflow-hidden">
                       {/* Floating energy orbs */}
                       <div className="absolute top-16 left-16 w-3 h-3 bg-gray-400 rounded-full opacity-60 animate-pulse shadow-lg shadow-[#1a1a1a]/40"></div>
                       <div className="absolute top-32 right-24 w-2 h-2 bg-gp-primary rounded-full opacity-40 animate-ping shadow-lg shadow-gp-primary/40"></div>
                       <div className="absolute bottom-32 left-24 w-2.5 h-2.5 bg-gp-highlight rounded-full opacity-50 animate-bounce shadow-lg shadow-gp-highlight/40"></div>
                       <div className="absolute bottom-16 right-16 w-2 h-2 bg-green-400 rounded-full opacity-60 animate-pulse shadow-lg shadow-green-400/50" style={{animationDelay: '2s'}}></div>
                       <div className="absolute top-1/2 left-8 w-1.5 h-1.5 bg-pink-400 rounded-full opacity-40 animate-ping shadow-lg shadow-pink-400/50" style={{animationDelay: '1s'}}></div>
                       <div className="absolute top-1/3 right-8 w-2 h-2 bg-orange-400 rounded-full opacity-50 animate-bounce shadow-lg shadow-orange-400/50" style={{animationDelay: '3s'}}></div>
                       
                       {/* Energy streams */}
                       <div className="absolute top-20 left-1/4 w-px h-20 bg-gradient-to-b from-transparent via-purple-400/30 to-transparent animate-pulse"></div>
                       <div className="absolute bottom-20 right-1/4 w-px h-20 bg-gradient-to-b from-transparent via-gp-primary/30 to-transparent animate-pulse" style={{animationDelay: '1s'}}></div>
                     </div>

                     {/* Add CSS animation for grid movement */}
                     <style jsx>{`
                       @keyframes grid-move {
                         0% { transform: translate(0, 0); }
                         100% { transform: translate(50px, 50px); }
                       }
                     `}</style>
                   </div>

                   {/* Real-World Protection Scenarios */}
                   <div className="mt-12">
                     <div className="text-center mb-8">
                       <h3 className="text-2xl font-bold text-white mb-2">Real-World Protection Scenarios</h3>
                       <p className="text-gray-300">See how Gatepoint prevents costly mistakes in production environments</p>
                     </div>

                     <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">
                       {/* Card 1: Financial Operations */}
                       <div className="group relative bg-gradient-to-br from-[#1a1a1a]/80 to-[#0e0e0e]/80 rounded-xl p-6 border border-green-500/20 hover:border-green-500/40 transition-all duration-500 hover:scale-105 hover:shadow-2xl hover:shadow-green-500/20 overflow-hidden">
                         {/* Animated background pattern */}
                         <div className="absolute inset-0 opacity-5">
                           <div className="absolute inset-0" style={{
                             backgroundImage: `url("data:image/svg+xml,%3Csvg width='40' height='40' viewBox='0 0 40 40' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%2300ff00' fill-opacity='0.1'%3E%3Cpath d='M20 20c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10zm10 0c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10z'/%3E%3C/g%3E%3C/svg%3E")`,
                             animation: 'float 6s ease-in-out infinite'
                           }}></div>
                         </div>

                         <div className="relative z-10">
                           {/* Header with animated icon */}
                           <div className="flex items-center gap-4 mb-4">
                             <div className="relative w-12 h-12 bg-gradient-to-br from-green-500 to-emerald-600 rounded-lg flex items-center justify-center shadow-lg group-hover:shadow-green-500/30 transition-all duration-300">
                               <div className="absolute inset-0 bg-gradient-to-br from-green-500 to-emerald-600 rounded-lg blur-sm opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                               <svg className="relative w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
                               </svg>
                             </div>
                             <div>
                               <h4 className="text-white font-bold text-lg group-hover:text-green-400 transition-colors duration-300">Financial Operations</h4>
                               <p className="text-gray-400 text-sm">Stripe Integration Protection</p>
                             </div>
                           </div>

                           {/* Scenario */}
                           <div className="mb-4 p-4 bg-[#0e0e0e]/50 rounded-lg border border-[#2e2e2e]/50">
                             <h5 className="text-green-300 font-semibold mb-2 flex items-center gap-2">
                               <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse"></div>
                               Scenario
                             </h5>
                             <p className="text-gray-300 text-sm">AI agent processes customer refunds automatically</p>
                           </div>

                           {/* Before/After Comparison */}
                           <div className="space-y-3 mb-4">
                             <div className="flex items-start gap-3 p-3 bg-red-900/20 border border-red-500/30 rounded-lg">
                               <div className="w-6 h-6 bg-red-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">❌</span>
                               </div>
                               <div>
                                 <h6 className="text-red-300 font-semibold text-sm mb-1">Without Gatepoint</h6>
                                 <p className="text-gray-300 text-xs">Agent could issue unlimited refunds without oversight</p>
                               </div>
                             </div>

                             <div className="flex items-start gap-3 p-3 bg-green-900/20 border border-green-500/30 rounded-lg group-hover:bg-green-900/30 transition-colors duration-300">
                               <div className="w-6 h-6 bg-green-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">✅</span>
                               </div>
                               <div>
                                 <h6 className="text-green-300 font-semibold text-sm mb-1">With Gatepoint</h6>
                                 <p className="text-gray-300 text-xs">Refunds &gt; $500 require human approval</p>
                               </div>
                             </div>
                           </div>

                           {/* Result with animation */}
                           <div className="p-4 bg-gradient-to-r from-green-900/30 to-emerald-900/30 border border-green-500/40 rounded-lg">
                             <div className="flex items-center justify-between">
                               <div>
                                 <h6 className="text-green-300 font-bold text-sm mb-1">Result</h6>
                                 <p className="text-white font-bold text-lg">Saved $50K</p>
                                 <p className="text-gray-300 text-xs">from accidental over-refunds</p>
                               </div>
                               <svg className="w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M12,2A10,10 0 0,1 22,12A10,10 0 0,1 12,22A10,10 0 0,1 2,12A10,10 0 0,1 12,2M12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20A8,8 0 0,0 20,12A8,8 0 0,0 12,4M12,6A6,6 0 0,1 18,12A6,6 0 0,1 12,18A6,6 0 0,1 6,12A6,6 0 0,1 12,6M12,8A4,4 0 0,0 8,12A4,4 0 0,0 12,16A4,4 0 0,0 16,12A4,4 0 0,0 12,8Z"/>
                               </svg>
                             </div>
                           </div>
                         </div>
                       </div>

                       {/* Card 2: Data Access */}
                       <div className="group relative bg-gradient-to-br from-[#1a1a1a]/80 to-[#0e0e0e]/80 rounded-xl p-6 border border-gp-primary/25 hover:border-gp-primary/40 transition-all duration-500 hover:scale-105 hover:shadow-2xl hover:shadow-gp-primary/20 overflow-hidden">
                         {/* Animated background pattern */}
                         <div className="absolute inset-0 opacity-5">
                           <div className="absolute inset-0" style={{
                             backgroundImage: `url("data:image/svg+xml,%3Csvg width='40' height='40' viewBox='0 0 40 40' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%2300aaff' fill-opacity='0.1'%3E%3Cpath d='M20 20c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10zm10 0c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10z'/%3E%3C/g%3E%3C/svg%3E")`,
                             animation: 'float 8s ease-in-out infinite'
                           }}></div>
                         </div>

                         <div className="relative z-10">
                           {/* Header with animated icon */}
                           <div className="flex items-center gap-4 mb-4">
                             <div className="relative w-12 h-12 bg-gradient-to-br from-gp-primary to-gp-highlight rounded-lg flex items-center justify-center shadow-lg group-hover:shadow-gp-primary/30 transition-all duration-300">
                               <div className="absolute inset-0 bg-gradient-to-br from-gp-primary to-gp-highlight rounded-lg blur-sm opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                               <svg className="relative w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M10 4H4c-1.11 0-2 .89-2 2v12c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2h-8l-2-2z"/>
                               </svg>
                             </div>
                             <div>
                               <h4 className="text-white font-bold text-lg group-hover:text-gp-primary transition-colors duration-300">Data Access</h4>
                               <p className="text-gray-400 text-sm">Database Protection</p>
                             </div>
                           </div>

                           {/* Scenario */}
                           <div className="mb-4 p-4 bg-[#0e0e0e]/50 rounded-lg border border-[#2e2e2e]/50">
                             <h5 className="text-gp-highlight font-semibold mb-2 flex items-center gap-2">
                               <div className="w-2 h-2 bg-gp-primary rounded-full animate-pulse"></div>
                               Scenario
                             </h5>
                             <p className="text-gray-300 text-sm">AI agent queries customer database for analytics</p>
                           </div>

                           {/* Before/After Comparison */}
                           <div className="space-y-3 mb-4">
                             <div className="flex items-start gap-3 p-3 bg-red-900/20 border border-red-500/30 rounded-lg">
                               <div className="w-6 h-6 bg-red-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">❌</span>
                               </div>
                               <div>
                                 <h6 className="text-red-300 font-semibold text-sm mb-1">Without Gatepoint</h6>
                                 <p className="text-gray-300 text-xs">Agent has 24/7 write access to customer data</p>
                               </div>
                             </div>

                             <div className="flex items-start gap-3 p-3 bg-gp-primary/10 border border-gp-primary/35 rounded-lg group-hover:bg-gp-primary/15 transition-colors duration-300">
                               <div className="w-6 h-6 bg-gp-primary rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">✅</span>
                               </div>
                               <div>
                                 <h6 className="text-gp-highlight font-semibold text-sm mb-1">With Gatepoint</h6>
                                 <p className="text-gray-300 text-xs">Read-only on weekends, writes require approval</p>
                               </div>
                             </div>
                           </div>

                           {/* Result with animation */}
                           <div className="p-4 bg-gradient-to-r from-gp-primary/20 to-gp-highlight/20 border border-gp-primary/40 rounded-lg">
                             <div className="flex items-center justify-between">
                               <div>
                                 <h6 className="text-gp-highlight font-bold text-sm mb-1">Result</h6>
                                 <p className="text-white font-bold text-lg">Zero Accidents</p>
                                 <p className="text-gray-300 text-xs">data deletions prevented</p>
                               </div>
                               <svg className="w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M12,1L3,5V11C3,16.55 6.84,21.74 12,23C17.16,21.74 21,16.55 21,11V5L12,1M12,7C13.4,7 14.8,8.6 14.8,10V11.5C15.4,11.5 16,12.4 16,13V16C16,16.6 15.6,17 15,17H9C8.4,17 8,16.6 8,16V13C8,12.4 8.4,11.5 9,11.5V10C9,8.6 10.6,7 12,7M12,8.2C11.2,8.2 10.2,9.2 10.2,10V11.5H13.8V10C13.8,9.2 12.8,8.2 12,8.2Z"/>
                               </svg>
                             </div>
                           </div>
                         </div>
                       </div>
                     </div>

                     {/* Additional Scenario Cards */}
                     <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                       {/* Card 3: Patient Records Access */}
                       <div className="group relative bg-gradient-to-br from-[#1a1a1a]/80 to-[#0e0e0e]/80 rounded-xl p-6 border border-gp-primary/25 hover:border-gp-primary/40 transition-all duration-500 hover:scale-105 hover:shadow-2xl hover:shadow-gp-primary/20 overflow-hidden">
                         {/* Animated background pattern */}
                         <div className="absolute inset-0 opacity-5">
                           <div className="absolute inset-0" style={{
                             backgroundImage: `url("data:image/svg+xml,%3Csvg width='40' height='40' viewBox='0 0 40 40' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%2300aaff' fill-opacity='0.1'%3E%3Cpath d='M20 20c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10zm10 0c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10z'/%3E%3C/g%3E%3C/svg%3E")`,
                             animation: 'float 7s ease-in-out infinite'
                           }}></div>
                         </div>

                         <div className="relative z-10">
                           {/* Header with animated icon */}
                           <div className="flex items-center gap-4 mb-4">
                             <div className="relative w-12 h-12 bg-gradient-to-br from-gp-primary to-gp-highlight rounded-lg flex items-center justify-center shadow-lg group-hover:shadow-gp-primary/30 transition-all duration-300">
                               <div className="absolute inset-0 bg-gradient-to-br from-gp-primary to-gp-highlight rounded-lg blur-sm opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                               <svg className="relative w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M19 8h-2v3h-3v2h3v3h2v-3h3v-2h-3V8zM4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-1 9H9V9h10v2z"/>
                               </svg>
                             </div>
                             <div>
                               <h4 className="text-white font-bold text-lg group-hover:text-gp-primary transition-colors duration-300">Patient Records Access</h4>
                               <div className="flex items-center gap-2">
                                 <p className="text-gray-400 text-sm">Epic EHR Integration</p>
                                 <div className="px-2 py-1 bg-green-900/30 border border-green-500/30 rounded text-xs text-green-300">HIPAA Compliant</div>
                               </div>
                             </div>
                           </div>

                           {/* Scenario */}
                           <div className="mb-4 p-4 bg-[#0e0e0e]/50 rounded-lg border border-[#2e2e2e]/50">
                             <h5 className="text-gp-highlight font-semibold mb-2 flex items-center gap-2">
                               <div className="w-2 h-2 bg-gp-primary rounded-full animate-pulse"></div>
                               Scenario
                             </h5>
                             <p className="text-gray-300 text-sm">AI medical assistant queries patient history for treatment recommendations</p>
                           </div>

                           {/* Before/After Comparison */}
                           <div className="space-y-3 mb-4">
                             <div className="flex items-start gap-3 p-3 bg-red-900/20 border border-red-500/30 rounded-lg">
                               <div className="w-6 h-6 bg-red-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">❌</span>
                               </div>
                               <div>
                                 <h6 className="text-red-300 font-semibold text-sm mb-1">Without Gatepoint</h6>
                                 <p className="text-gray-300 text-xs">Agent has unrestricted access to all patient records</p>
                               </div>
                             </div>

                             <div className="flex items-start gap-3 p-3 bg-gp-primary/10 border border-gp-primary/35 rounded-lg group-hover:bg-gp-primary/15 transition-colors duration-300">
                               <div className="w-6 h-6 bg-gp-primary rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">✅</span>
                               </div>
                               <div>
                                 <h6 className="text-gp-highlight font-semibold text-sm mb-1">With Gatepoint</h6>
                                 <ul className="text-gray-300 text-xs space-y-1 mt-1">
                                   <li>• Access only during business hours (9 AM - 6 PM)</li>
                                   <li>• Can only view records for scheduled appointments</li>
                                   <li>• Any download requires physician approval</li>
                                   <li>• All access logged for HIPAA compliance</li>
                                 </ul>
                               </div>
                             </div>
                           </div>

                           {/* Result with animation */}
                           <div className="p-4 bg-gradient-to-r from-gp-primary/20 to-gp-highlight/20 border border-gp-primary/40 rounded-lg">
                             <div className="flex items-center justify-between">
                               <div>
                                 <h6 className="text-gp-highlight font-bold text-sm mb-1">Result</h6>
                                 <p className="text-white font-bold text-lg">Zero Unauthorized Access</p>
                                 <p className="text-gray-300 text-xs">audit-ready logs for HIPAA compliance</p>
                               </div>
                               <svg className="w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20Z"/>
                               </svg>
                             </div>
                           </div>
                         </div>
                       </div>

                       {/* Card 4: Personal Data & Privacy */}
                       <div className="group relative bg-gradient-to-br from-[#1a1a1a]/80 to-[#0e0e0e]/80 rounded-xl p-6 border border-[#2e2e2e] hover:border-[#2e2e2e] transition-all duration-500 hover:scale-105 hover:shadow-2xl hover:shadow-gray-900/50 overflow-hidden">
                         {/* Animated background pattern */}
                         <div className="absolute inset-0 opacity-5">
                           <div className="absolute inset-0" style={{
                             backgroundImage: `url("data:image/svg+xml,%3Csvg width='40' height='40' viewBox='0 0 40 40' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='%23a855f7' fill-opacity='0.1'%3E%3Cpath d='M20 20c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10zm10 0c0-5.5-4.5-10-10-10s-10 4.5-10 10 4.5 10 10 10 10-4.5 10-10z'/%3E%3C/g%3E%3C/svg%3E")`,
                             animation: 'float 9s ease-in-out infinite'
                           }}></div>
                         </div>

                         <div className="relative z-10">
                           {/* Header with animated icon */}
                           <div className="flex items-center gap-4 mb-4">
                             <div className="relative w-12 h-12 bg-gradient-to-br from-gray-600 to-gray-700 rounded-lg flex items-center justify-center shadow-lg group-hover:shadow-gray-900/50 transition-all duration-300">
                               <div className="absolute inset-0 bg-gradient-to-br from-gray-600 to-gray-700 rounded-lg blur-sm opacity-50 group-hover:opacity-75 transition-opacity duration-300"></div>
                               <svg className="relative w-6 h-6 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10A2,2 0 0,1 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z"/>
                               </svg>
                             </div>
                             <div>
                               <h4 className="text-white font-bold text-lg group-hover:text-gray-300 transition-colors duration-300">Personal Data & Privacy</h4>
                               <div className="flex items-center gap-2">
                                 <p className="text-gray-400 text-sm">Customer Service Integration</p>
                                 <div className="px-2 py-1 bg-[#1a1a1a]/60 border border-[#2e2e2e] rounded text-xs text-gray-300">GDPR Compliant</div>
                               </div>
                             </div>
                           </div>

                           {/* Scenario */}
                           <div className="mb-4 p-4 bg-[#0e0e0e]/50 rounded-lg border border-[#2e2e2e]/50">
                             <h5 className="text-gray-300 font-semibold mb-2 flex items-center gap-2">
                               <div className="w-2 h-2 bg-gray-400 rounded-full animate-pulse"></div>
                               Scenario
                             </h5>
                             <p className="text-gray-300 text-sm">AI customer service agent handles user data requests and support tickets</p>
                           </div>

                           {/* Before/After Comparison */}
                           <div className="space-y-3 mb-4">
                             <div className="flex items-start gap-3 p-3 bg-red-900/20 border border-red-500/30 rounded-lg">
                               <div className="w-6 h-6 bg-red-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">❌</span>
                               </div>
                               <div>
                                 <h6 className="text-red-300 font-semibold text-sm mb-1">Without Gatepoint</h6>
                                 <p className="text-gray-300 text-xs">Agent can access any user's email, phone, address</p>
                               </div>
                             </div>

                             <div className="flex items-start gap-3 p-3 bg-[#1a1a1a]/50 border border-[#2e2e2e] rounded-lg group-hover:bg-[#0e0e0e]/60 transition-colors duration-300">
                               <div className="w-6 h-6 bg-gray-500 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">
                                 <span className="text-white text-xs">✅</span>
                               </div>
                               <div>
                                 <h6 className="text-gray-300 font-semibold text-sm mb-1">With Gatepoint</h6>
                                 <ul className="text-gray-300 text-xs space-y-1 mt-1">
                                   <li>• Can only access data for active support tickets</li>
                                   <li>• Cannot bulk export user lists</li>
                                   <li>• PII updates require manager approval</li>
                                   <li>• Automatic data anonymization for analytics</li>
                                   <li>• User deletion requests fast-tracked (GDPR)</li>
                                 </ul>
                               </div>
                             </div>
                           </div>

                           {/* Result with animation */}
                           <div className="p-4 bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] rounded-lg">
                             <div className="flex items-center justify-between">
                               <div>
                                 <h6 className="text-gray-300 font-bold text-sm mb-1">Result</h6>
                                 <p className="text-white font-bold text-lg">Full GDPR Compliance</p>
                                 <p className="text-gray-300 text-xs">zero data breach incidents</p>
                               </div>
                               <svg className="w-8 h-8 text-white" fill="currentColor" viewBox="0 0 24 24">
                                 <path d="M12,4A4,4 0 0,1 16,8A4,4 0 0,1 12,12A4,4 0 0,1 8,8A4,4 0 0,1 12,4M12,14C16.42,14 20,15.79 20,18V20H4V18C4,15.79 7.58,14 12,14Z"/>
                               </svg>
                             </div>
                           </div>
                         </div>
                       </div>
                     </div>
                   </div>

                   {/* Spacing */}
                   <div style={{marginTop: '5.5rem'}}></div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-gradient-to-br from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-6 rounded-xl">
                <h3 className="text-xl font-semibold text-white mb-3">Developer quickstart</h3>
                <p className="text-gray-300 mb-4">Make your first API request in minutes. Learn the basics of the Gatepoint platform.</p>
                <button 
                  onClick={() => setActiveSection('quick-start')}
                  className="bg-gp-primary text-white px-4 py-2 rounded-lg font-medium hover:bg-gp-primary/80 transition-colors"
                >
                  Get started
                </button>
              </div>

              <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-6 rounded-xl">
                <h3 className="text-xl font-semibold text-white mb-3">Build with Gatepoint</h3>
                <p className="text-gray-300 mb-4">Design and version agent workflows with our SDK or use the dashboard for visual management.</p>
                <div className="flex gap-3">
                  <button 
                    onClick={() => setActiveSection('partner-sdk')}
                    className="bg-[#1a1a1a] text-white px-4 py-2 rounded-lg font-medium hover:bg-[#2e2e2e] transition-colors"
                  >
                    + Deploy
                  </button>
                  <button 
                    onClick={() => setActiveSection('policy-management')}
                    className="bg-[#1a1a1a] text-white px-4 py-2 rounded-lg font-medium hover:bg-[#2e2e2e] transition-colors"
                  >
                    + Optimize
                  </button>
                </div>
              </div>
            </div>
          </div>
        );

      case 'installation':
        return (
          <div className="space-y-8">
            <div>
              <h2 className="text-3xl font-bold text-white mb-4">Installation & Setup</h2>
              <p className="text-gray-300 text-lg">Get started with the Gatepoint Partner SDK in just a few steps.</p>
            </div>

            <div className="space-y-6">
              <div>
                <h3 className="text-xl font-semibold text-white mb-3">Prerequisites</h3>
                <ul className="list-disc list-inside space-y-2 text-gray-300">
                  <li>Node.js 20+</li>
                  <li>Access to a Gatepoint Gateway instance</li>
                  <li>Tenant credentials from your Gatepoint administrator</li>
                </ul>
              </div>
              
              <div>
                <h3 className="text-xl font-semibold text-white mb-3">Install the SDK</h3>
                <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg mb-4">
                  <p className="text-gray-300 mb-2">Install the Gatepoint Partner SDK:</p>
                  <div className="flex items-center justify-between bg-black/50 p-3 rounded">
                    <code className="text-green-400">npm install gatepoint</code>
                    <button
                      onClick={() => copyToClipboard('npm install gatepoint')}
                      className="text-gray-400 hover:text-white transition-colors"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xl font-semibold text-white mb-3">Get Your Credentials</h3>
                <div className="bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-6 rounded-lg mb-4">
                  <h4 className="font-semibold text-white mb-3">Required Credentials</h4>
                  <div className="space-y-3">
                    <div className="flex items-center space-x-3">
                      <div className="w-2 h-2 bg-gp-primary rounded-full"></div>
                      <span className="text-gray-300"><code className="text-gp-primary">agentPrivateKey</code> - Your agent's private key (auto-generated)</span>
                    </div>
                  </div>
                  <div className="mt-4 p-3 bg-gp-primary/10 border border-gp-primary/35 rounded-lg">
                    <p className="text-gp-highlight/80 text-sm">
                      <strong>Coming Soon:</strong> Login/signup portal will manage tenant ID, tenant API key, and agent ID automatically.
                    </p>
                  </div>
                </div>
                <p className="text-gray-300 text-sm">
                  For now, contact your Gatepoint administrator. Soon you'll be able to sign up and get started instantly through our portal.
                </p>
              </div>

              <div>
                <h3 className="text-xl font-semibold text-white mb-3">Environment Variables (Simplified)</h3>
                <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                  <p className="text-gray-300 mb-2">Create a <code className="text-gp-primary">.env</code> file with minimal configuration:</p>
                  <div className="flex items-center justify-between bg-black/50 p-3 rounded">
                    <code className="text-gp-primary">GATEPOINT_AGENT_PRIVATE_KEY</code><code className="text-white">=</code><code className="text-green-400">agent_private_key_b64</code>
                    <button 
                      onClick={() => copyToClipboard('GATEPOINT_AGENT_PRIVATE_KEY=agent_private_key_b64')}
                      className="text-gray-400 hover:text-white transition-colors"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="mt-4 p-3 bg-green-900/20 border border-green-500/30 rounded-lg">
                    <p className="text-green-200 text-sm">
                      <strong>Future:</strong> Only 2 environment variables needed! Portal will handle the rest.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      case 'quick-start':
        return (
          <div className="space-y-8">
            <div>
              <h2 className="text-3xl font-bold text-white mb-4">Quick Start</h2>
              <p className="text-gray-300 text-lg">Get up and running with Gatepoint in just a few minutes.</p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              <div>
                <h3 className="text-xl font-semibold text-white mb-4">Partner SDK Quick Start</h3>
                <div className="bg-[#0e0e0e] border border-[#2e2e2e] rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2 bg-[#1a1a1a] border-b border-[#2e2e2e]">
                    <span className="text-gray-300 text-sm">javascript</span>
                    <button
                      onClick={() => copyToClipboard(`import { GatepointAgent } from 'gatepoint';

const agent = new GatepointAgent({
  baseUrl: process.env.GATEPOINT_BASE_URL,
  agentPrivateKey: process.env.GATEPOINT_AGENT_PRIVATE_KEY
});

await agent.ready();

const result = await agent.invokeTool('web_search');
console.log(result);`)}
                      className="text-gray-400 hover:text-white transition-colors"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="p-4 overflow-x-auto">
                    <pre className="text-sm text-green-400 whitespace-pre-wrap">
{`import { GatepointAgent } from 'gatepoint';

const agent = new GatepointAgent({
  agentPrivateKey: process.env.GATEPOINT_AGENT_PRIVATE_KEY
});

await agent.ready();

const result = await agent.invokeTool('web_search');
console.log(result);`}
                    </pre>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xl font-semibold text-white mb-4">Next Steps</h3>
                <div className="space-y-4">
                  <div className="bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">1. Get Credentials</h4>
                    <p className="text-gray-300 text-sm">Contact your Gatepoint administrator to obtain your tenant and agent credentials.</p>
                  </div>
                  
                  <div className="bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">2. Initialize Agent</h4>
                    <p className="text-gray-300 text-sm">Create a new GatepointAgent instance with your credentials and call agent.ready().</p>
                  </div>
                  
                  <div className="bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">3. Invoke Tools</h4>
                    <p className="text-gray-300 text-sm">Use agent.invokeTool() to execute tools and make secure API calls through Gatepoint.</p>
                  </div>
                  
                  <div className="bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">4. Handle Responses</h4>
                    <p className="text-gray-300 text-sm">Process the results from your tool invocations and build your application logic.</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      case 'policy-management':
        return (
          <div className="space-y-8">
            <div>
              <h2 className="text-3xl font-bold text-white mb-4">AI Policy Builder</h2>
              <p className="text-gray-300 text-lg">Describe your security rules in plain English, and our AI will generate the policy JSON automatically.</p>
            </div>

            <div className="space-y-6">
              <div className="bg-gradient-to-r from-[#1a1a1a]/50 to-[#0e0e0e]/50 border border-[#2e2e2e] p-6 rounded-xl">
                <h3 className="text-xl font-semibold text-white mb-3">AI-Powered Policy Creation</h3>
                <p className="text-gray-300 mb-4">
                  No more manual JSON editing! Simply describe your security requirements in natural language, 
                  and our AI will generate the complete policy configuration for you.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-[#0e0e0e]/50 p-4 rounded-lg">
                    <h4 className="font-semibold text-green-400 mb-2">1. Describe Rules</h4>
                    <p className="text-gray-300 text-sm">"Block requests to unknown domains" or "Require approval for large data exports"</p>
                  </div>
                  <div className="bg-[#0e0e0e]/50 p-4 rounded-lg">
                    <h4 className="font-semibold text-gp-primary mb-2">2. AI Generates</h4>
                    <p className="text-gray-300 text-sm">Our LLM creates the complete policy JSON with all the technical details</p>
                  </div>
                  <div className="bg-[#0e0e0e]/50 p-4 rounded-lg">
                    <h4 className="font-semibold text-gray-300 mb-2">3. Auto-Deploy</h4>
                    <p className="text-gray-300 text-sm">Policy is automatically saved to our server and activated immediately</p>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xl font-semibold text-white mb-3">Example Policy Rules</h3>
                <div className="space-y-4">
                  <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">Data Protection</h4>
                    <p className="text-gray-300 text-sm mb-2">Example rules you can describe:</p>
                    <ul className="list-disc list-inside space-y-1 text-gray-300 text-sm">
                      <li>"Block any requests that contain personal information like SSN or credit card numbers"</li>
                      <li>"Require approval for any data exports larger than 1000 records"</li>
                      <li>"Mask sensitive fields in all API responses"</li>
                    </ul>
                  </div>

                  <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">Access Control</h4>
                    <p className="text-gray-300 text-sm mb-2">Example rules you can describe:</p>
                    <ul className="list-disc list-inside space-y-1 text-gray-300 text-sm">
                      <li>"Only allow requests to approved domains like api.example.com"</li>
                      <li>"Block all requests from IP addresses outside our office network"</li>
                      <li>"Require additional authentication for admin operations"</li>
                    </ul>
                  </div>

                  <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-white mb-2">Rate Limiting</h4>
                    <p className="text-gray-300 text-sm mb-2">Example rules you can describe:</p>
                    <ul className="list-disc list-inside space-y-1 text-gray-300 text-sm">
                      <li>"Limit each agent to 100 requests per hour"</li>
                      <li>"Block requests that exceed 1MB payload size"</li>
                      <li>"Require approval for requests that cost more than $10"</li>
                    </ul>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xl font-semibold text-white mb-3">How It Works</h3>
                <div className="space-y-4">
                  <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-green-400 mb-2">Step 1: Access the Dashboard</h4>
                    <p className="text-gray-300 text-sm">Go to the Policy Builder section in your Gatepoint dashboard</p>
                  </div>
                  
                  <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-gp-primary mb-2">Step 2: Describe Your Rules</h4>
                    <p className="text-gray-300 text-sm">Type your security requirements in plain English using our chat interface</p>
                  </div>
                  
                  <div className="bg-[#0e0e0e] border border-[#2e2e2e] p-4 rounded-lg">
                    <h4 className="font-semibold text-gray-300 mb-2">Step 3: Review & Deploy</h4>
                    <p className="text-gray-300 text-sm">Review the generated policy, make adjustments if needed, and deploy with one click</p>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xl font-semibold text-white mb-3">Sample Policy (Generated by AI)</h3>
                <div className="bg-[#0e0e0e] border border-[#2e2e2e] rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2 bg-[#1a1a1a] border-b border-[#2e2e2e]">
                    <span className="text-gray-300 text-sm">city-briefing-policy.json</span>
                    <button 
                      onClick={() => copyToClipboard(`{
  "policy_id": "city-briefing-http-guardrails",
  "schema_version": "2024-05-01",
  "name": "City briefing agent HTTP guardrails",
  "description": "Restrict the city briefing agent to the documented data providers and scrub sensitive response fields.",
  "scope": {
    "tenant_id": "demo-tenant",
    "agent_id": "city-briefing-demo",
    "tool_id": "*"
  },
  "default_effect": "deny",
  "rules": [
    {
      "id": "allow-nominatim-geocode",
      "description": "Allow geocode lookups against OpenStreetMap's search endpoint.",
      "phase": "request",
      "match": [
        { "jsonpath": "$.meta.stage", "operator": "equals", "value": "geocode" },
        {
          "jsonpath": "$.args.url",
          "operator": "hostname_in",
          "value": ["nominatim.openstreetmap.org"]
        }
      ],
      "effect": "allow",
      "reason": "Permit the documented geocoding provider."
    },
    {
      "id": "flag-high-winds",
      "description": "Escalate for human review when wind speeds exceed the operational threshold.",
      "phase": "response",
      "match": [
        { "jsonpath": "$.meta.stage", "operator": "equals", "value": "weather" },
        {
          "jsonpath": "$.http_response.body.current.wind_speed_10m",
          "operator": "greater_than",
          "value": 15
        }
      ],
      "effect": "require_approval",
      "reason": "High winds require operator confirmation before sharing guidance."
    }
  ]
}`)}
                      className="text-gray-400 hover:text-white transition-colors"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="p-4 overflow-x-auto">
                    <pre className="text-sm text-green-400 whitespace-pre-wrap">
{`{
  "policy_id": "city-briefing-http-guardrails",
  "schema_version": "2024-05-01",
  "name": "City briefing agent HTTP guardrails",
  "description": "Restrict the city briefing agent to the documented data providers and scrub sensitive response fields.",
  "scope": {
    "tenant_id": "demo-tenant",
    "agent_id": "city-briefing-demo",
    "tool_id": "*"
  },
  "default_effect": "deny",
  "rules": [
    {
      "id": "allow-nominatim-geocode",
      "description": "Allow geocode lookups against OpenStreetMap's search endpoint.",
      "phase": "request",
      "effect": "allow",
      "reason": "Permit the documented geocoding provider."
    },
    {
      "id": "flag-high-winds",
      "description": "Escalate for human review when wind speeds exceed the operational threshold.",
      "phase": "response",
      "effect": "require_approval",
      "reason": "High winds require operator confirmation before sharing guidance."
    }
  ]
}`}
                    </pre>
                  </div>
                </div>
                <p className="text-gray-300 text-sm mt-3">
                  This is an example of a policy generated from natural language rules like "Only allow requests to OpenStreetMap" and "Require approval for high wind speeds."
                </p>
              </div>

              <div className="bg-yellow-900/20 border border-yellow-500/30 p-4 rounded-lg">
                <div className="flex items-start space-x-3">
                  <AlertTriangle className="w-5 h-5 text-yellow-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <h4 className="font-semibold text-yellow-400 mb-2">Optional: Download Policy JSON</h4>
                    <p className="text-gray-300 text-sm">
                      While our server automatically stores and manages your policies, you can also download the generated JSON 
                      files if you want to review them locally or use them in custom integrations.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      default:
        return (
          <div className="space-y-8">
            <div>
              <h2 className="text-3xl font-bold text-white mb-4">Documentation</h2>
              <p className="text-gray-300 text-lg">Select a topic from the sidebar to view detailed documentation.</p>
            </div>
          </div>
        );
    }
  };

  return (
    <div className="min-h-screen bg-[#070707] text-white">
      {/* Navbar */}
      <Navbar />
      
      <div className="flex">
        {/* Sidebar */}
        <div className="w-80 bg-[#0e0e0e]/95 border-r border-[#1a1a1a] flex flex-col">
        {/* Search */}
        <div className="p-4 border-b border-[#1a1a1a]">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-[#1a1a1a] border border-[#2e2e2e] rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-gp-primary focus:border-transparent"
            />
            <div className="absolute right-3 top-1/2 transform -translate-y-1/2">
              <span className="text-xs text-gray-500">CTRL K</span>
            </div>
          </div>
        </div>

        {/* Navigation */}
        <div className="flex-1 overflow-y-auto">
          {navigationItems.map((category, categoryIndex) => (
            <div key={category.category} className="border-b border-[#1a1a1a]">
              <div className="px-4 py-3">
                <h3 className="text-sm font-semibold text-gray-400 uppercase tracking-wider">
                  {category.category}
                </h3>
              </div>
              <div className="pb-2">
                {category.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeSection === item.id;
                  
                  return (
                    <button
                      key={item.id}
                      onClick={() => setActiveSection(item.id)}
                      className={`w-full px-4 py-2 flex items-center space-x-3 text-left hover:bg-[#0e0e0e] transition-colors ${
                        isActive ? 'bg-[#0e0e0e] text-white border-r-2 border-gp-primary' : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4 flex-shrink-0" />
                      <span className="text-sm">{item.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

        {/* Main Content */}
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-4xl mx-auto px-8 py-12">
            {getActiveContent()}
          </div>
        </div>
      </div>
    </div>
  );
};

export default DocsPage;
