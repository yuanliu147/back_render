import './index.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { RemoteDataProvider } from './data/DataProvider';
import { StaticDataProvider } from './data/StaticDataProvider';

const isStatic = (window as any).__BACK_RENDER_MODE__ === 'static';
const provider = isStatic ? new StaticDataProvider() : new RemoteDataProvider();

createRoot(document.getElementById('root')!).render(
  <App provider={provider} />,
);
