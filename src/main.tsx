import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';

function App() {
  return <h1>SQL Sheet</h1>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
