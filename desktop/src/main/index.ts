// First, so loading it marks when this script began. See startup-marks.ts.
import { logStartupMarks, mark } from './startup-marks';
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import * as http from 'http';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { getUsageStats, onAppStarted, registerAccountIpc, shutdownAccount } from './account';
import { DOWNLOAD_PAGE_URL, getAutoUpdater, initAutoUpdater } from './auto-update';
import { closeAppDb, registerAppDbIpc } from './app-db-ipc';
import { registerCredentialIpc } from './credential-store';
import { ensureSampleDatabase, SAMPLE_DATABASE_FILE } from './sample-database';
import { useSeparateDevDataDir } from './data-dir';
import { startControlPlaneServer } from './mcp/control-plane-server';
import { registerInvestigationIpc } from './mcp/investigations';
import { closeAllConversations, registerBuiltInAgentIpc } from './agent/built-in-agent';
import { watchBridge } from './mcp/render-bridge';
import { CONTROL_PLANE_PORT, describePortInUse, isPortInUse, PINE_PORT } from './ports';
import { getLaunchPath, getResourcesRoot } from './resources';
import { ServerHandle, startServer } from './server-process';
import { DeepLinkParams, parseDeepLink } from './deep-link';
import { generateToken, removeControlPlaneInfo, writeControlPlaneInfo } from './launch-secrets';

let mainWindow: BrowserWindow | null = null;
let serverHandle: ServerHandle | null = null;
// The pine server starting up. Started before Electron is ready, so the JVM
// boots while Electron does. main() waits for it.
let serverStarting: Promise<ServerHandle> | null = null;
let controlPlaneServer: http.Server | null = null;
let quitting = false;

// `beamlynx --app-version` should just print the desktop app's own version
// and exit - not launch the GUI, not contend for the single-instance lock
// below. Deliberately NOT `--version`/`-v`: those are Chromium/Electron's
// own reserved switches, consumed natively before any of this file's JS
// ever runs - confirmed live: `electron dist/main/index.js --version`
// printed Electron's *own* framework version ("31.7.7"), not the app's, and
// the packaged AppImage produced no output at all for the same flag. There
// is no way to override that from application code - it's handled below
// the JS layer. A differently-named flag sidesteps the collision entirely.
// `app.getVersion()` reads straight from the bundled package.json (see
// app-builder-lib's handling), so it's already correct with no extra
// wiring. `process.exit`, not `app.exit`/`app.quit` - this needs to be an
// immediate, synchronous stop before any of Electron's async startup/
// lifecycle machinery (single-instance lock, menu, server process) gets a
// chance to do anything.
if (process.argv.includes('--app-version')) {
  console.log(app.getVersion());
  process.exit(0);
}

// --- Deep link handling (beamlynx://run?connection=<id>&expression=<pine-expr>) ---
// A click can arrive before the renderer -- or even the window -- exists:
// macOS's open-url can fire pre-ready, and a cold Linux launch already has
// the URL sitting in argv before anything is set up. Queue it and flush
// once the renderer signals it has mounted (see the 'renderer:ready' IPC
// handler in runDesktopApp below), rather than dropping a cold-start click
// silently.
let pendingDeepLink: DeepLinkParams | null = null;

// Fresh for every launch of the GUI app. See launch-secrets.ts.
const pineToken = generateToken();
const controlPlaneToken = generateToken();
let rendererReady = false;

function handleDeepLink(url: string): void {
  const params = parseDeepLink(url);
  if (!params) return;
  if (rendererReady && mainWindow) {
    mainWindow.webContents.send('deep-link:open-query', params);
  } else {
    pendingDeepLink = params;
  }
}

function findDeepLinkArg(argv: string[]): string | undefined {
  return argv.find(arg => arg.startsWith('beamlynx://'));
}

// Chromium's desktop-environment auto-detection (which safeStorage's Linux
// backend selection relies on) only recognizes a fixed list of DEs --
// GNOME, KDE, XFCE, Cinnamon, Unity, etc. On anything outside that list
// (tiling WMs like Hyprland, Sway, i3), it reports no key storage available
// at all, even when a real secret service (most commonly gnome-keyring) is
// running and reachable on the session bus -- confirmed empirically: with
// no override, safeStorage.isEncryptionAvailable() returns false under
// Hyprland despite gnome-keyring-daemon owning org.freedesktop.secrets.
// Force a backend explicitly instead of relying on that heuristic. Must run
// before the app is ready, so it's called at module load, before any
// app.on/app.whenReady registration below.
function configureLinuxPasswordStore(): void {
  if (process.platform !== 'linux') return;
  const desktop = `${process.env.XDG_CURRENT_DESKTOP ?? ''} ${process.env.DESKTOP_SESSION ?? ''}`.toLowerCase();
  const isKde = desktop.includes('kde') || !!process.env.KDE_SESSION_VERSION;
  // Plasma 5 runs KWallet 5; forcing kwallet6 there left safeStorage with no
  // backend, so saving a connection was refused with no hint why.
  const kwallet = process.env.KDE_SESSION_VERSION === '5' ? 'kwallet5' : 'kwallet6';
  app.commandLine.appendSwitch('password-store', isKde ? kwallet : 'gnome-libsecret');
}

// Windows/Linux: no menu bar at all. It only ever duplicated beamlynx-ui's
// own header (search, connection picker, settings) with a generic
// File/Edit/View/Window strip, and Ctrl+C/V/X/Z work fine in Chromium text
// fields on these platforms without a Menu -- Menu.setApplicationMenu(null)
// is Electron's own documented way to remove it (has no effect on macOS,
// handled separately below). This still needs to be an explicit null, not
// just skipping the setApplicationMenu call below entirely -- an app that
// never calls it at all falls back to Electron's own built-in default menu,
// which binds Ctrl+W to role: 'close' and would intercept it before the
// renderer's own "close tab" keybinding ever saw it (see
// beamlynx-ui's utils/keybindings.ts). Passing null removes the menu bar
// with no accelerators of its own, so there's nothing left to intercept it.
//
// macOS is different: Cmd+C/V/X and undo/redo in text fields are wired
// through the Edit menu's roles as native accelerators, so an app with no
// Menu at all silently loses them -- a well-documented Electron gotcha, not
// specific to this app. Kept minimal for that reason alone: the app-name
// menu (About/Hide/Quit, expected on every Mac app regardless) plus a bare
// Edit menu. View/Window (reload/zoom/devtools/fullscreen/minimize) are
// dropped -- they're not needed for clipboard/undo to work, and
// beamlynx-ui's own UI doesn't expose equivalents either.
function buildMenu(): Menu | null {
  if (process.platform !== 'darwin') {
    return null;
  }

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
  ];

  return Menu.buildFromTemplate(template);
}

// Hands a link to the OS's default handler only for web and mail links.
// shell.openExternal opens whatever the OS associates with a scheme, which
// includes local files and installer-style protocol handlers.
const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

function openExternalIfSafe(url: string): void {
  try {
    if (EXTERNAL_PROTOCOLS.has(new URL(url).protocol)) {
      void shell.openExternal(url);
      return;
    }
  } catch {
    // not a URL
  }
  console.warn('[navigation] refused to open external link:', url);
}

// Whether the main window may navigate to `url` itself. file:// covers the
// packaged static export (loading.html -> index.html, and index.html's own
// loads); same-origin covers the dev-mode `next dev` server
// (BEAMLYNX_DEV_UI_URL, see loadRealUi() below) hot reloading itself.
// Everything else is an outbound link -- the app has no legitimate reason to
// navigate its own window anywhere else.
//
// A URL that doesn't parse stays out: the check runs before anything can
// throw, so a throw can't let the navigation through.
// The app's own files: the loading page and the packaged UI. Nothing else on
// disk may load in the window. Every page that does gets the preload's
// bridge, saved passwords included, so a local .html dropped on the window
// would otherwise have them too.
function isAppFile(target: URL): boolean {
  let file: string;
  try {
    file = path.resolve(fileURLToPath(target));
  } catch {
    return false;
  }
  const loading = path.resolve(__dirname, '..', '..', 'assets', 'loading.html');
  const uiDir = path.resolve(getResourcesRoot(), 'ui');
  return file === loading || file.startsWith(uiDir + path.sep);
}

function staysInWindow(url: string): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.protocol === 'file:') return isAppFile(target);
  let currentOrigin: string | undefined;
  try {
    currentOrigin = new URL(mainWindow?.webContents.getURL() ?? '').origin;
  } catch {
    currentOrigin = undefined;
  }
  return !!currentOrigin && target.origin === currentOrigin;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    // The page has no <title>, so this is the window's name everywhere it
    // shows: the title bar, the taskbar, Alt-Tab.
    title: 'Beamlynx',
    width: 1200,
    height: 800,
    // A BrowserWindow shown immediately (Electron's default) paints blank/
    // white for a brief moment before its first frame -- loading.html hasn't
    // loaded and rendered yet. backgroundColor matches loading.html's own
    // background (assets/loading.html, itself matched to beamlynx-ui's dark
    // theme default) so there's a solid, correctly-colored window from the
    // instant it appears, and show only once that first frame is actually
    // ready to display.
    show: false,
    backgroundColor: '#1a1b26',
    // The taskbar/window icon on Linux and Windows. macOS ignores this and
    // uses the bundle's .icns (see electron-builder.yml).
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      // Read by the preload, which hands it to beamlynx-ui's getBaseUrl().
      // The dev build's server is on a different port than the installed
      // app's (see ports.ts).
      // --dev-build shows beamlynx-ui's DEV chip, so this copy can't be
      // mistaken for the installed app when both are open.
      // The server's address is 127.0.0.1, never `localhost`: that name can
      // resolve to ::1 first, where the server doesn't listen, and where
      // another account on this machine could, and receive the token and
      // every saved password the app sends.
      // The launch token is not an argument: a process's arguments are
      // readable by every user on the machine. The preload asks for it
      // (pine-server:token below).
      additionalArguments: [
        `--pine-server-url=http://127.0.0.1:${PINE_PORT}`,
        ...(app.isPackaged ? [] : ['--dev-build']),
      ],
    },
  });

  // Whether the page can take agents' work (see render-bridge.ts). Not until
  // beamlynx-ui says so, and not again after a reload until it says so again.
  // A link the window refuses (will-navigate below) doesn't count as a reload.
  watchBridge(mainWindow, staysInWindow);

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Without this, an external link (e.g. beamlynx.com in the Settings
  // About section) navigates the app's own window in place instead of
  // opening in the user's actual browser -- Electron's default for
  // target="_blank"/window.open with no handler.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalIfSafe(url);
    return { action: 'deny' };
  });
  // No menu bar on any platform (see buildMenu's own doc comment), so there's
  // no "Toggle Developer Tools" accelerator to fall back on either - without
  // this, DevTools is completely unreachable, dev build or not. Dev-only:
  // shipping this in a packaged build would let any end user pop it open,
  // which isn't the point (this is for us to see what a bug report actually
  // looked like server-side, not a feature for users).
  if (!app.isPackaged) {
    const toggleDevToolsOnShortcut = (_event: unknown, input: { key: string; control: boolean; meta: boolean; shift: boolean }) => {
      const isF12 = input.key === 'F12';
      const isToggleCombo =
        (input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i';
      if (isF12 || isToggleCombo) {
        mainWindow?.webContents.toggleDevTools();
      }
    };
    mainWindow.webContents.on('before-input-event', toggleDevToolsOnShortcut);
    // Once DevTools is open, keyboard focus is usually inside its own panel -
    // a separate WebContents from the page's - so the listener above never
    // sees the second press and the shortcut only ever opens it, never
    // closes it (confirmed live). Attaching the same handler to the
    // DevTools panel's own WebContents is what makes the shortcut toggle
    // both ways regardless of which side currently has focus.
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow?.webContents.devToolsWebContents?.on('before-input-event', toggleDevToolsOnShortcut);
    });
  }

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (staysInWindow(url)) return;
    event.preventDefault();
    // A URL that doesn't parse is just refused.
    if (URL.canParse(url)) openExternalIfSafe(url);
  });

  // Shown immediately, before the server is up -- see loadRealUi() below for
  // why this can't just be the real UI loaded early.
  mainWindow.loadFile(path.join(__dirname, '..', '..', 'assets', 'loading.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Swaps the loading screen for the real UI, once the server is confirmed
// ready. Loading the real UI before that point (instead of a splash) was
// considered and rejected: beamlynx-ui only shows a brief "Connecting..."
// state for its first (near-instant) failed request, then falls through to
// "Pine server is not running" for any repeat user whose local storage
// already has onboardingServer=true from a prior successful connection --
// that's a worse first impression during the several-second JVM boot than
// a simple splash.
// Chromium buffers localStorage writes in memory and only periodically
// flushes them to disk -- it doesn't happen on every write. An abrupt quit
// can race that flush and lose whatever the renderer had just written,
// which looks like user preferences (vim mode, sidebar width, theme, etc.
// -- see beamlynx-ui's store/preferences.ts) or saved connections silently
// reverting/disappearing after a restart. Call this before every quit path
// so pending writes are forced to disk first.
//
// Uses session.defaultSession rather than mainWindow.webContents.session --
// confirmed empirically that mainWindow is already null by the time this
// matters for a normal window-close quit: Electron's window 'closed' event
// (which nulls out our reference, see createWindow() below) fires before
// 'window-all-closed'/'before-quit' does, so a mainWindow-guarded flush
// silently no-ops on that path. It only ever worked for the
// restart-to-update path below, where the renderer is still alive when
// it's called (the IPC message that triggers it could only have been sent
// by a live renderer) -- not a real fix for the more common "just close
// the window" quit.
//
// flushStorageData() itself has no completion signal (fire-and-forget), so
// a short grace delay follows to give the actual disk write a chance to
// land before the process exits for real.
async function flushRendererStorage(): Promise<void> {
  session.defaultSession.flushStorageData();
  await new Promise(resolve => setTimeout(resolve, 300));
}

function loadRealUi(): void {
  if (!mainWindow) return;
  mark('ui-load');
  // A dev build prints how long this launch took, once the real UI is in.
  if (!app.isPackaged) {
    mainWindow.webContents.once('did-finish-load', () => {
      mark('ui-loaded');
      logStartupMarks();
    });
  }

  // Dev-only escape hatch: point the window at a running `next dev` server
  // instead of the staged static export, so UI changes hot-reload without
  // rerunning build-ui-export.sh (a full static rebuild) on every edit.
  // Doesn't apply to a packaged app -- BEAMLYNX_DEV_UI_URL is just not set
  // there. See beamlynx-desktop's DEVELOPMENT.md.
  const devUiUrl = process.env.BEAMLYNX_DEV_UI_URL;
  if (devUiUrl) {
    mainWindow.loadURL(devUiUrl);
  } else {
    mainWindow.loadFile(path.join(getResourcesRoot(), 'ui', 'index.html'));
  }
}

// When the bundled server stops on its own, offer to start it again. Every
// query failed until the app was quit and reopened before. The restart keeps
// this launch's token, so the window's UI can keep talking to it; its
// database connections are gone and reconnect as tabs are used.
function watchServer(handle: ServerHandle): void {
  handle.onUnexpectedExit(async ({ code, signal, stderrTail }) => {
    if (quitting) return;
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'The pine server stopped',
      message: 'The pine server stopped unexpectedly.',
      detail: `Exit code: ${code}, signal: ${signal}\n\n${stderrTail.trim().slice(-2000) || '(nothing was printed)'}`,
      buttons: ['Restart server', 'Quit Beamlynx'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) {
      app.quit();
      return;
    }
    try {
      serverHandle = await startServer(pineToken);
      watchServer(serverHandle);
    } catch (err) {
      dialog.showErrorBox("The pine server couldn't be restarted", err instanceof Error ? err.message : String(err));
      app.quit();
    }
  });
}

async function main(): Promise<void> {
  mark('ready');
  Menu.setApplicationMenu(buildMenu());
  // The sample database counts as its own type, so it doesn't swell the
  // number of people who connect a SQLite file of their own.
  const samplePath = path.join(app.getPath('userData'), SAMPLE_DATABASE_FILE);
  registerCredentialIpc((dbType, input) =>
    getUsageStats().capture('connection_added', {
      database_type: dbType === 'sqlite' && input.dbName === samplePath ? 'sample' : dbType,
    }),
  );
  // The path of the sample database (sample-database.ts), built on first use.
  ipcMain.handle('sample-database:prepare', () => ensureSampleDatabase(app.getPath('userData')));
  registerInvestigationIpc();
  registerBuiltInAgentIpc(() => mainWindow);
  registerAppDbIpc();
  registerAccountIpc();

  // Checked before anything opens, so a taken port gets a plain explanation
  // instead of an uncaught EADDRINUSE. The pine server's port is checked in
  // startServer(), after it has reaped any server a crashed run left behind.
  if (await isPortInUse(CONTROL_PLANE_PORT)) {
    dialog.showErrorBox("Beamlynx can't start", await describePortInUse(CONTROL_PLANE_PORT));
    // The pine server is already starting (see runDesktopApp). Stop it, or it
    // outlives the app: before-quit only stops a server that finished starting.
    await serverStarting?.then(
      handle => handle.stop(),
      () => {},
    );
    app.quit();
    return;
  }

  // Started here rather than after the server/UI are up -- it only starts
  // accepting real work once a run_query/complete_query request actually
  // arrives and finds mainWindow set (see control-plane-server.ts), so
  // there's no ordering requirement with startServer()/loadRealUi() below.
  //
  // Written before the server listens, so the --mcp relay never finds the
  // port open with no token (or a previous launch's token) to send.
  writeControlPlaneInfo(app.getPath('userData'), { port: CONTROL_PLANE_PORT, token: controlPlaneToken });
  controlPlaneServer = startControlPlaneServer({
    getMainWindow: () => mainWindow,
    token: controlPlaneToken,
    port: CONTROL_PLANE_PORT,
  });

  // Show the window (with a loading splash) immediately instead of waiting
  // for the pine server (JVM boot, up to ~15s) -- previously nothing
  // rendered at all during that gap.
  createWindow();
  // Usage stats and the daily profile sync. Only here, in the GUI app: the
  // --mcp relay never reaches main(), so an agent starting it isn't counted.
  onAppStarted();

  try {
    serverHandle = await (serverStarting ?? startServer(pineToken));
  } catch (err) {
    dialog.showErrorBox("Beamlynx can't start", err instanceof Error ? err.message : String(err));
    app.quit();
    return;
  }

  watchServer(serverHandle);

  loadRealUi();
  if (mainWindow) {
    initAutoUpdater(mainWindow);
  }
}

// Everything that constitutes the normal GUI app -- pulled into its own
// function (rather than left at module top level, as it was before the
// --mcp relay existed) so the branch above can skip all of it entirely for
// `beamlynx --mcp`. A hoisted function declaration, so calling it before its
// textual definition (see the branch above) is fine -- same reason
// buildMenu/createWindow/etc. above can be declared after their call sites.
function runDesktopApp(): void {
  // Registered before any app.whenReady()-gated work below, per Electron's
  // own requirement for 'open-url' (macOS can fire it pre-ready). Harmless
  // to call on other platforms; setAsDefaultProtocolClient no-ops there
  // without an electron-builder `protocols` registration to back it, and
  // the Linux/deb case (the only Linux target this handles registration
  // for -- see electron-builder.yml) instead delivers the URL via argv,
  // handled below.
  // A dev build runs as the bare Electron binary, which needs the app's
  // directory to know what to run. Registered without it, beamlynx:// links
  // on a developer's machine opened an empty Electron instead of the
  // installed app.
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient('beamlynx');
  } else {
    app.setAsDefaultProtocolClient('beamlynx', process.execPath, [app.getAppPath()]);
  }
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  // Without this, nothing stops a second instance from launching against the
  // same userData dir (e.g. a stale process left behind by a crash or a
  // SIGKILL that the pine-server.pid handling below already has to account
  // for on the server side, or simply double-clicking the launcher). Two
  // live instances each hold their own in-memory copy of the renderer's
  // localStorage; whichever one's Chromium session happens to flush to disk
  // *last* wins, silently overwriting newer changes from the other with
  // stale data -- this is a well-documented Electron footgun, not specific
  // to this app. requestSingleInstanceLock() makes any second launch quit
  // immediately instead, and focuses the already-running window so it's not
  // just a silent no-op from the user's perspective.
  //
  // The running copy is told through 'second-instance' below and focuses its
  // window. That isn't enough on its own: some desktops (Hyprland, for one)
  // don't raise a window on focus(), so quitting silently looked like the
  // app had failed to start. Say so instead, except when the hand-off is the
  // point: a deep link, or the --mcp relay starting the app (see
  // stdio-relay.ts's launchGuiDetached).
  const gotSingleInstanceLock = app.requestSingleInstanceLock();
  if (!gotSingleInstanceLock) {
    if (findDeepLinkArg(process.argv) || process.argv.includes('--launched-by-mcp')) {
      app.quit();
      return;
    }
    app.whenReady().then(() => {
      dialog.showMessageBoxSync({
        type: 'info',
        title: 'Beamlynx is already running',
        message: 'Beamlynx is already open',
        detail: 'Switch to its window to keep working.',
        buttons: ['OK'],
      });
      app.quit();
    });
    return;
  }

  // Start the pine server now, not on 'ready'. The JVM takes about a second
  // to boot, and Electron takes a while longer to get ready, so the two
  // overlap instead of following each other. Nothing in startServer() needs
  // Electron to be ready: it only reads paths, checks a port and spawns. A
  // failure is shown in main(), once a dialog can be. The empty catch only
  // stops Node from reporting the failure as unhandled before main() sees it.
  serverStarting = startServer(pineToken);
  serverStarting.catch(() => {});

  app.on('second-instance', (_event, argv) => {
    const deepLinkArg = findDeepLinkArg(argv);
    if (deepLinkArg) {
      handleDeepLink(deepLinkArg);
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Cold start on Linux: a beamlynx:// click that launched this process
  // (rather than reaching an already-running one via second-instance above)
  // has the URL sitting in argv from the very first launch.
  const coldStartDeepLink = findDeepLinkArg(process.argv);
  if (coldStartDeepLink) {
    handleDeepLink(coldStartDeepLink);
  }

  configureLinuxPasswordStore();

  // The bundled server's launch token, for the preload to hand to
  // beamlynx-ui. Asked for, not passed as an argument (see createWindow),
  // and given only to the main window while it shows the app's own UI.
  ipcMain.on('pine-server:token', event => {
    const isAppPage = event.sender === mainWindow?.webContents && staysInWindow(event.senderFrame?.url ?? '');
    event.returnValue = isAppPage ? pineToken : '';
  });

  // Signals that the renderer has mounted DeepLinkHandler and is ready to
  // receive 'deep-link:open-query' -- flushes anything that arrived before
  // this point (open-url pre-ready, or the cold-start argv check above).
  ipcMain.on('renderer:ready', () => {
    rendererReady = true;
    if (pendingDeepLink && mainWindow) {
      mainWindow.webContents.send('deep-link:open-query', pendingDeepLink);
      pendingDeepLink = null;
    }
  });

  // Backs the Settings "MCP setup instructions" panel -- the executable path
  // varies by install location and packaging format (.app bundle vs.
  // deb-installed binary), so it's resolved at click time here rather than
  // baked into any static instructions text.
  //
  // Packaged vs. dev mode need different args, not just a different path:
  // in a packaged build, the app's own binary (getLaunchPath(), which also
  // handles an AppImage) is a complete invocation with just `--mcp`. In dev mode
  // (`npm run start` -> `electron .`), process.execPath is the raw Electron
  // binary from node_modules. Electron needs an app directory argument to
  // know which package.json's `main` to load -- without one, it never
  // reaches this file's `--mcp` check at all, so spawning just `--mcp`
  // alone gives it no app to load. app.getAppPath() resolves to that
  // directory in dev (and to the packaged
  // app's root when packaged, where this branch isn't taken anyway).
  //
  // The name differs too, so a dev build can be registered as its own MCP
  // server next to the installed app's. Each relay talks only to its own
  // app (see ports.ts).
  ipcMain.handle('mcp:get-setup-info', () => {
    if (app.isPackaged) {
      return { name: 'beamlynx', command: getLaunchPath(), args: ['--mcp'] };
    }
    return { name: 'beamlynx-dev', command: process.execPath, args: [app.getAppPath(), '--mcp'] };
  });

  // Backs the Settings About section's "App version" row -- app.getVersion()
  // reads package.json's own version field, same value `beamlynx --app-version`
  // prints from the CLI.
  ipcMain.handle('app:get-version', () => app.getVersion());

  // Triggered by the renderer's "Restart to install" button (see
  // ui/components/UpdateChip.tsx and RequiredUpdateScreen.tsx). Stops the server and marks
  // `quitting` ourselves first, same as a normal quit -- so that by the
  // time quitAndInstall() gets to firing its own 'before-quit', our handler
  // below just no-ops instead of calling event.preventDefault() and
  // interfering with electron-updater's native install-and-relaunch
  // handoff.
  ipcMain.on('restart-to-update', async () => {
    quitting = true;
    await flushRendererStorage();
    await shutdownAccount();
    closeAppDb();
    if (serverHandle) {
      await serverHandle.stop();
    }
    getAutoUpdater().quitAndInstall();
  });

  // The "Download" button, shown when this copy can't update itself. The
  // address is fixed here, so the window can't open anything else this way.
  ipcMain.on('open-download-page', () => openExternalIfSafe(DOWNLOAD_PAGE_URL));

  app.on('ready', main);

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', async event => {
    if (quitting || !serverHandle) return;
    quitting = true;
    event.preventDefault();
    closeAllConversations();
    controlPlaneServer?.close();
    removeControlPlaneInfo(app.getPath('userData'));
    await flushRendererStorage();
    await shutdownAccount();
    closeAppDb();
    await serverHandle.stop();
    app.quit();
  });
}

// `beamlynx --mcp` is what Claude Code/Claude Desktop actually spawn (see
// beamlynx-plans/completed/2026-08-15-mcp-server-and-url-scheme.md) -- a thin
// stdio relay, not a second GUI. It must never contend for the single-instance
// lock in runDesktopApp (that's the GUI's lock to hold), never create a
// window, and must have nothing else in this module's normal startup path
// racing it.
//
// At the end of the file, so every variable above is initialised before
// either path runs. runDesktopApp() reads some of them straight away: a
// beamlynx:// link in argv at a cold start used to crash here with "Cannot
// access 'rendererReady' before initialization".
//
// The relay's module (and the MCP SDK and zod it loads, ~50 ms) is loaded only
// on this path, so the GUI app never pays for it.
useSeparateDevDataDir();

if (process.argv.includes('--mcp')) {
  import('./mcp/stdio-relay')
    .then(({ startMcpRelay }) => startMcpRelay())
    .catch(err => {
      console.error('[mcp] fatal error starting MCP relay:', err);
      process.exit(1);
    });
} else {
  runDesktopApp();
}
