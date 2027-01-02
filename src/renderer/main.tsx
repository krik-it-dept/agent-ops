import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/tokens.css';
import './styles/app.css';
import './styles/work.css';
import './styles/polish.css';
import './styles/mcp.css';
import './styles/backup.css';
import './styles/scorecard.css';
import './styles/suggestions.css';
import { openingHash } from './routes';
import { loadPreference } from './preferences';
import { allowFixtureMode } from './client';

const normalized = openingHash(
  window.location.hash,
  loadPreference('wb-ui', {}),
);
if (normalized !== window.location.hash)
  history.replaceState(null, '', normalized);
try {
  const prefs: unknown = JSON.parse(localStorage.getItem('wb-prefs') || '{}');
  if (
    prefs &&
    typeof prefs === 'object' &&
    'theme' in prefs &&
    ['system', 'light', 'dark'].includes(String(prefs.theme))
  )
    document.documentElement.dataset.theme = String(prefs.theme);
  if (
    prefs &&
    typeof prefs === 'object' &&
    'textSize' in prefs &&
    ['small', 'default', 'large', 'larger'].includes(String(prefs.textSize))
  )
    document.documentElement.dataset.textSize = String(prefs.textSize);
} catch {
  /* Theme falls back to system when optional browser preferences are unavailable. */
}

// Windows draws its caption buttons over the app bar (titleBarOverlay).
if (
  (navigator as Navigator & { windowControlsOverlay?: { visible: boolean } })
    .windowControlsOverlay?.visible
)
  document.documentElement.classList.add('window-controls');

function mount() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
// Only main can authorize sample mode; a query string alone cannot switch a release to fake data.
void window.agentOps.app
  .getInfo({})
  .then(
    (result) => {
      allowFixtureMode(result.ok && result.value.sampleModeAllowed === true);
    },
    () => {},
  )
  .finally(mount);
