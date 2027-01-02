import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';
import './index.css';
import { installHostedVoqalize } from './lib/voqalizeHosted.ts';

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <App />
  </ThemeProvider>
);

// Voqalize's hosted agent provides its own call button and voice session.
void installHostedVoqalize();
