import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './index.css';
import { AgentsProvider } from './context/AgentsContext';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AgentsProvider>
      <App />
    </AgentsProvider>
  </React.StrictMode>,
);
