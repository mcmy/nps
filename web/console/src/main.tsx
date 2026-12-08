import { createRoot } from 'react-dom/client';
import App from './components/App';
import { StandaloneIPRegistration } from './components/IPRegistration';
import { I18nProvider } from './lib/i18n';
import './styles/global.css';

const root = document.getElementById('root')!;
createRoot(root).render(root.dataset.ipRegistration
  ? <I18nProvider><StandaloneIPRegistration /></I18nProvider>
  : <App />);
