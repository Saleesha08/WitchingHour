import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/cinzel/600.css';
import '@fontsource/cinzel/700.css';
import '@fontsource-variable/inter';
import './styles/index.css';
import App from './App';
import { soundEngine } from './audio/soundEngine';
import { fitToScreen } from './fitToScreen';

fitToScreen();
soundEngine.init();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
