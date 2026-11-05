# Gatepoint Web UI

A modern React landing page for Gatepoint — the Trust Gateway for AI Agents.

## 🚀 Quick Start

### Prerequisites

- Node.js 18+
- npm or yarn

### Installation

1. **Install dependencies:**

   ```bash
   pnpm install   # at the repository root
   cd web-ui
   ```

2. **Start development server:**

   ```bash
   pnpm dev
   ```

3. **Open your browser:**
   Navigate to `http://localhost:5173`

### Build for Production

```bash
pnpm build
pnpm preview
```

## 📁 Project Structure

```
web-ui/
├── public/                 # Static assets
├── src/
│   ├── components/
│   │   ├── layout/         # Navbar, Footer
│   │   ├── sections/       # Hero, Features, Demo, etc.
│   │   ├── ui/             # Reusable UI components
│   │   └── demo/           # Demo-specific components
│   ├── hooks/              # Custom React hooks
│   ├── utils/              # Utility functions
│   ├── constants/          # Data constants
│   ├── App.jsx             # Main app component
│   ├── main.jsx            # Entry point
│   └── index.css           # Global styles
├── package.json
├── vite.config.js
├── tailwind.config.js
└── postcss.config.js
```

## 🎨 Features

- **Modern React 18** with hooks
- **Vite** for fast development and building
- **Tailwind CSS** for styling
- **Lucide React** for icons
- **Responsive design** (mobile, tablet, desktop)
- **Smooth scroll animations** with Intersection Observer
- **Component-based architecture** for maintainability

## 🧩 Components

### Layout Components

- `Navbar` - Top navigation with logo and menu
- `Footer` - Bottom footer with branding and links

### Section Components

- `HeroSection` - Main hero with CTA buttons
- `CodeExampleSection` - Syntax-highlighted code example
- `DemoSection` - Interactive demo with flow diagram
- `FeaturesSection` - 6-feature grid with hover effects
- `CTASection` - Final call-to-action with stats

### UI Components

- `FeatureCard` - Reusable feature card with hover animations
- `DemoStateButton` - Button for demo state selection
- `AppIcon` - SVG icons for external tools (Gmail, Slack, etc.)

### Demo Components

- `FlowDiagram` - Interactive agent → gateway → tools flow
- `AgentBox` - AI Agent visualization
- `GatewayBox` - Gatepoint gateway with policy states
- `ToolsBox` - Grid of external tool icons

## 🎯 Custom Hooks

- `useScrollAnimation` - Intersection Observer for scroll animations

## 📊 Constants

- `demoStates` - Demo state configurations (allow/deny/pending)
- `features` - Feature data for the features grid

## 🎨 Styling

All styling uses Tailwind CSS classes:

- Dark theme (`gray-950`, `gray-900` backgrounds)
- Purple/blue gradient accents
- Hover animations and transitions
- Responsive grid layouts

## 🔧 Development

### Adding New Components

1. Create component in appropriate folder (`components/`, `ui/`, etc.)
2. Export as named export
3. Import and use in parent component

### Adding New Features

1. Add feature data to `constants/features.js`
2. Update `FeatureCard` if needed
3. Add to `FeaturesSection`

### Customizing Animations

- Modify `useScrollAnimation` hook for scroll behavior
- Update transition classes in components
- Add new animation states as needed

## 📱 Responsive Design

- **Mobile**: Stacked layout, single column
- **Tablet**: 2-column grids where appropriate
- **Desktop**: 3-column grids, full layouts

## 🚀 Deployment

The app builds to static files that can be deployed to any static hosting service:

- **Vercel**: Connect GitHub repo, auto-deploy
- **Netlify**: Drag & drop `dist/` folder
- **GitHub Pages**: Use GitHub Actions
- **AWS S3**: Upload `dist/` contents

## 📄 License

Open source - see main Gatepoint project for license details.
