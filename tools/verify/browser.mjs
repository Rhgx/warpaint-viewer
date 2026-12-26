// Cross-platform Chromium/Edge discovery and process cleanup for headless verification scripts.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

function which(command) {
  const tool = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(tool, [command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (result.status !== 0) return null;
  const line = result.stdout.split(/\r?\n/).find((entry) => entry.trim().length > 0);
  return line ? line.trim() : null;
}

/** Resolves a Chromium-based browser binary via BROWSER_PATH or platform defaults. */
export function findBrowser() {
  const override = process.env.BROWSER_PATH?.trim();
  if (override) {
    if (existsSync(override)) return override;
    const found = which(override);
    if (found) return found;
    throw new Error(`BROWSER_PATH points to a missing browser executable: ${override}`);
  }

  const candidates = [];
  if (process.platform === 'win32') {
    candidates.push(
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    for (const command of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable']) {
      const found = which(command);
      if (found) return found;
    }
  }

  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  throw new Error('No Chromium, Chrome, or Edge browser found. Set BROWSER_PATH to the browser executable.');
}

/** WebGL-capable GPU/SwiftShader flags appropriate for the current platform and environment. */
export function browserGpuFlags() {
  if (process.platform === 'win32') {
    return ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
  }
  if (process.platform === 'darwin') {
    return ['--enable-gpu', '--ignore-gpu-blocklist'];
  }
  // Headless Linux / CI runners rarely expose a hardware GPU; SwiftShader provides WebGL 2.
  return [
    '--enable-webgl',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ];
}

/** Spawns a child process in its own process group on POSIX so teardown cleans up grandchildren. */
export function spawnManaged(command, args) {
  return spawn(command, args, {
    stdio: 'ignore',
    detached: process.platform !== 'win32',
  });
}

/** Opens a DevTools connection. Calls fail once it closes, so a browser that dies cannot leave a script waiting. */
export async function connectCdp(url, onEvent) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error(`Could not connect to the browser at ${url}`)), { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method) {
      onEvent(message);
      return;
    }
    const call = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) call.reject(new Error(`${call.method}: ${message.error.message}`));
    else call.resolve(message.result);
  });
  ws.addEventListener('close', () => {
    for (const { reject, method } of pending.values()) reject(new Error(`${method}: the browser closed the connection`));
    pending.clear();
  });

  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) {
      reject(new Error(`${method}: the browser connection is closed`));
      return;
    }
    const id = ++nextId;
    pending.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { send, close: () => ws.close() };
}

/** Terminates a process and its descendants cross-platform. */
export function stopProcessTree(child) {
  if (child.pid == null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already exited.
  }
}
