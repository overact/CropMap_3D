/**
 * Application entry point: capability probe → WebGL2 check →
 *   functional 2D fallback | 3D app bootstrap.
 */
import { App } from './app/App';
import { detectDeviceProfile, detectWebGL2 } from './capabilities/CapabilityDetector';

const LOG_PREFIX = '[wagga-crop-3d]';

function mountFatalError(container: HTMLElement, message: string): void {
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.textContent = message;
  box.style.margin = 'auto';
  box.style.maxWidth = '34rem';
  box.style.padding = '1rem 1.25rem';
  box.style.borderRadius = '8px';
  box.style.background = 'rgba(122, 34, 34, 0.9)';
  box.style.color = '#ffffff';
  box.style.fontSize = '14px';
  box.style.lineHeight = '1.5';
  container.style.display = 'flex';
  container.appendChild(box);
}

async function bootstrap(): Promise<void> {
  const container = document.querySelector<HTMLElement>('#app');
  if (!container) {
    console.error(`${LOG_PREFIX} #app root element is missing — cannot mount the viewer.`);
    return;
  }
  container.replaceChildren();

  const capability = detectWebGL2();
  console.info(`${LOG_PREFIX} capability probe`, capability);

  if (!capability.webgl2) {
    // Functional 2D fallback — never a blank page (goal section 14).
    const { mountFallback2D } = await import('./app/Fallback2D');
    mountFallback2D({ container });
    return;
  }

  const profile = detectDeviceProfile(capability);
  console.info(`${LOG_PREFIX} device profile: ${profile}`);

  let app: App | null = null;
  try {
    app = new App({ container, profile });
    await app.start();
  } catch (err) {
    console.error(`${LOG_PREFIX} failed to start`, err);
    app?.dispose();
    container.replaceChildren();
    mountFatalError(
      container,
      'The 3D viewer failed to start while loading its data products. ' +
        'Check the browser console for details and reload to retry.',
    );
  }
}

void bootstrap();
