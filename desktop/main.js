// desktop/main.js — Electron main process con boot protegido (splash + update check pre-BD)
const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { execSync, exec } = require('child_process');
// IMPORTANTE: createApp NO se importa aquí — se hace lazy-require dentro de startBackend()
// para garantizar que la BD no se abra hasta que pasemos por el update check.
const { getDbPath, getDbConfigPath, DEFAULT_DB_DIR, initDb } = require('../backend/config/db');

const PORT = 3500;
const GH_REPO = 'xJp-P/control-tc';
const BOOT_UPDATE_TIMEOUT_MS = 60 * 1000;

// Paletas v7 del arranque: las mismas True Black / Blanco Perla de la app (public/index.html, :root).
const SPLASH_TEMAS = {
  dark: { bg: '#000000', surface2: '#111111', surface3: '#191919', line: 'rgba(255,255,255,0.08)', lineStrong: 'rgba(255,255,255,0.16)',
    text: '#f5f5f4', text2: '#a3a3a0', text3: '#858580', inverseBg: '#f5f5f4', inverseText: '#0a0a0a', accent: '#5b9bf0', track: 'rgba(255,255,255,0.08)', crit: '#d03b3b' },
  light: { bg: '#f6f6f3', surface2: '#fbfbf9', surface3: '#ecece8', line: 'rgba(10,10,10,0.07)', lineStrong: 'rgba(10,10,10,0.16)',
    text: '#0a0a0a', text2: '#4b4b47', text3: '#6b6b66', inverseBg: '#0a0a0a', inverseText: '#fafafa', accent: '#2a6fd1', track: 'rgba(10,10,10,0.07)', crit: '#d03b3b' },
};

// El TEMA del arranque vive en un archivo propio (userData/apariencia.json): el splash se dibuja antes de
// que exista la app, asi que no puede leer el localStorage de la ventana. La app lo escribe cada vez que
// el usuario cambia el tema (IPC 'tema-cambiado'). Sin archivo, o si no se puede leer: oscuro, el mismo
// valor por defecto de la app. Es independiente de la base de datos: el arranque no la toca.
function aparienciaPath() { return path.join(app.getPath('userData'), 'apariencia.json'); }
function leerTemaArranque() {
  try { return JSON.parse(fs.readFileSync(aparienciaPath(), 'utf8')).tema === 'light' ? 'light' : 'dark'; }
  catch (_) { return 'dark'; }
}
function guardarTemaArranque(tema) {
  const t = tema === 'light' ? 'light' : 'dark';
  if (leerTemaArranque() === t && fs.existsSync(aparienciaPath())) return;
  try {
    fs.mkdirSync(path.dirname(aparienciaPath()), { recursive: true });
    fs.writeFileSync(aparienciaPath(), JSON.stringify({ tema: t }), 'utf8');
  } catch (e) { console.log('[Arranque] no se pudo guardar el tema:', e.message); }
}

let mainWindow;
let splashWin;
let server;
let db;
let macUpdateVersion = null;        // usado por banner in-app (post-boot)
let macUpdateScript = null;
let pendingUpdateVersion = null;    // usado por boot flow (FASE 4a)

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ═══════════════════════════════════════════════════════════════════
// FASE 4b — Backend & BD (NUNCA se ejecuta antes del update check)
// ═══════════════════════════════════════════════════════════════════
function startBackend() {
  // Lazy require: el módulo backend/app.js solo se carga ahora, justo antes
  // de abrir la BD. Si una versión vieja tiene un bug que corrompe la BD al
  // arrancar, esta línea no se ejecuta si el splash detectó y aplicó la
  // actualización.
  // Lo que falle al ABRIR la base (unidad desconectada, archivo bloqueado o dañado) llega como
  // excepcion; un puerto ocupado no lanza, emite 'error'. Los dos rechazan la promesa con su `fase`
  // para que el arranque muestre el error grave en vez de quedarse en "Abriendo tus datos".
  return new Promise((resolve, reject) => {
    let result;
    try {
      const createApp = require('../backend/app');
      // Inyectamos readIaKey: el backend descifra la API key on-demand (solo al llamar
      // a la IA), usando safeStorage del main process. La key nunca viaja por HTTP ni
      // llega al frontend.
      result = createApp(undefined, { readIaKey });
    } catch (err) {
      return reject(Object.assign(err instanceof Error ? err : new Error(String(err)), { fase: 'bd' }));
    }
    db = result.db;
    server = result.app.listen(PORT, '127.0.0.1', () => {
      console.log(`Backend running on http://127.0.0.1:${PORT}`);
      resolve();
    });
    server.on('error', (err) => reject(Object.assign(err, { fase: 'puerto' })));
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: SPLASH_TEMAS[leerTemaArranque()].bg,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    show: false   // se muestra explícitamente desde whenReady DESPUÉS de cerrar el splash
  });

  // `npm start -- --novedades` abre la ventana de novedades aunque ya se haya visto (para revisar textos).
  mainWindow.loadURL(`http://127.0.0.1:${PORT}` + (process.argv.includes('--novedades') ? '/?novedades' : ''));

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ═══════════════════════════════════════════════════════════════════
// FASE 2 — Splash window (sin BD, sin servidor). Diseño v7 (prototipo aprobado el 11-nov).
// ═══════════════════════════════════════════════════════════════════
// Iconos del splash (los mismos trazos de public/js/iconos.js).
const SPLASH_ICO = {
  wifi: 'M1 1l22 22 M16.72 11.06A10.94 10.94 0 0119 12.55 M5 12.55a10.94 10.94 0 015.17-2.39 M10.71 5.05A16 16 0 0122.58 9 M1.42 9a15.91 15.91 0 014.7-2.88 M8.53 16.11a6 6 0 016.95 0 M12 20h.01',
  download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  alert: 'M12 9v4 M12 17h.01 M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z',
  right: 'M9 18l6-6-6-6',
};
const splashIco = (n, s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${SPLASH_ICO[n]}"/></svg>`;

// Inter va DENTRO del HTML: el splash se carga como data: URL y no puede pedir archivos locales. Si
// la fuente no se puede leer, el splash cae a la del sistema (Segoe UI) y sigue igual.
function splashFuente() {
  try { return fs.readFileSync(path.join(__dirname, '..', 'public', 'fonts', 'inter-latin-wght.woff2')).toString('base64'); }
  catch (_) { return null; }
}

function buildSplashHtml(tema) {
  const c = SPLASH_TEMAS[tema] || SPLASH_TEMAS.dark;
  const inter = splashFuente();
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><style>
${inter ? `@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;src:url(data:font/woff2;base64,${inter}) format('woff2');}` : ''}
*{box-sizing:border-box;margin:0;padding:0;}
html,body{width:100%;height:100%;overflow:hidden;font-family:'Inter','Segoe UI Variable Text','Segoe UI',system-ui,-apple-system,sans-serif;background:${c.bg};color:${c.text};-webkit-user-select:none;user-select:none;-webkit-font-smoothing:antialiased;}
body{position:relative;border:1px solid ${c.lineStrong};}
#vLoading,#vOffline,#vUpdateError,#vFatal{position:absolute;inset:0;flex-direction:column;}
#vLoading{display:flex;}
#vOffline,#vUpdateError,#vFatal{display:none;}
.centro{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 32px 0;text-align:center;}
.marca{width:46px;height:46px;border-radius:13px;display:grid;place-items:center;background:${c.inverseBg};color:${c.inverseText};font-weight:700;font-size:16px;letter-spacing:-0.02em;}
.nombre{margin-top:14px;font-size:17px;font-weight:600;letter-spacing:-0.015em;}
#splashMsg{margin-top:6px;font-size:13px;color:${c.text2};min-height:18px;}
.barra{position:relative;width:200px;height:3px;border-radius:2px;background:${c.track};overflow:hidden;}
#barIndet{margin-top:18px;}
#barIndet i{position:absolute;top:0;bottom:0;left:-35%;width:35%;border-radius:2px;background:${c.text2};animation:barra 1.5s cubic-bezier(.2,.7,.2,1) infinite;}
@keyframes barra{to{left:100%;}}
#barWrap{display:none;align-items:center;gap:10px;margin-top:18px;}
#barWrap.show{display:flex;}
#splashBar{position:absolute;top:0;bottom:0;left:0;width:0%;border-radius:2px;background:${c.text2};transition:width .2s ease;}
#splashPct{font-size:12px;color:${c.text3};font-variant-numeric:tabular-nums;min-width:38px;text-align:right;}
#countdown{margin-top:12px;font-size:12px;color:${c.text3};min-height:16px;font-variant-numeric:tabular-nums;}
.version{padding:0 0 14px;text-align:center;font-size:11.5px;color:${c.text3};}
.problema{flex:1;display:flex;flex-direction:column;padding:26px 28px 20px;}
.ic{width:36px;height:36px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:${c.surface3};color:${c.text2};}
#vFatal .ic{color:${c.crit};}
.titulo{margin-top:14px;font-size:15px;font-weight:600;letter-spacing:-0.01em;line-height:1.35;}
.texto{margin-top:6px;font-size:12.5px;color:${c.text2};line-height:1.5;}
details{margin-top:8px;font-size:12px;color:${c.text3};}
summary{display:inline-flex;align-items:center;gap:4px;list-style:none;cursor:pointer;}
summary::-webkit-details-marker{display:none;}
summary:hover{color:${c.text2};}
details[open] summary svg{transform:rotate(90deg);}
#fatalDetail{margin-top:6px;max-height:52px;overflow:auto;padding:6px 10px;border-radius:8px;background:${c.surface2};border:1px solid ${c.line};overflow-wrap:anywhere;-webkit-user-select:text;user-select:text;}
.botones{margin-top:auto;display:flex;justify-content:flex-end;gap:8px;}
button{height:34px;padding:0 14px;border-radius:10px;font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;}
.prim{border:0;background:${c.inverseBg};color:${c.inverseText};font-weight:600;}
.prim:hover{opacity:.88;}
.sec{border:1px solid ${c.line};background:transparent;color:${c.text2};}
.sec:hover{background:${c.surface2};color:${c.text};border-color:${c.lineStrong};}
button:focus-visible,summary:focus-visible{outline:2px solid ${c.accent};outline-offset:2px;}
@media (prefers-reduced-motion:reduce){#barIndet i{animation:none;left:0;width:40%;}}
</style></head><body>
<div id="vLoading" role="status">
<div class="centro">
<div class="marca" aria-hidden="true">TC</div>
<div class="nombre">Control TC</div>
<div id="splashMsg">Buscando actualizaciones</div>
<div class="barra" id="barIndet" aria-hidden="true"><i></i></div>
<div id="barWrap"><div class="barra"><div id="splashBar"></div></div><span id="splashPct">0 %</span></div>
<div id="countdown"></div>
</div>
<div class="version" id="splashVersion"></div>
</div>
<div id="vOffline" role="alertdialog" aria-labelledby="tOffline"><div class="problema">
<div class="ic">${splashIco('wifi', 20)}</div>
<div class="titulo" id="tOffline">No se pudo comprobar si hay una versión nueva</div>
<p class="texto">No hay conexión o el servidor no respondió en 60 segundos. Puedes seguir con la versión instalada.</p>
<div class="botones"><button class="sec" id="btnQuit">Cerrar</button><button class="prim" id="btnContinue">Continuar</button></div>
</div></div>
<div id="vUpdateError" role="alertdialog" aria-labelledby="tUpdate"><div class="problema">
<div class="ic">${splashIco('download', 20)}</div>
<div class="titulo" id="tUpdate">No se pudo instalar la versión nueva</div>
<p class="texto" id="updateErrorMsg">Lo más seguro es cerrar y volver a intentarlo. También puedes seguir con la versión actual.</p>
<div class="botones"><button class="sec" id="btnContinueUpdate">Seguir con la actual</button><button class="prim" id="btnQuitUpdate">Cerrar y reintentar</button></div>
</div></div>
<div id="vFatal" role="alertdialog" aria-labelledby="tFatal"><div class="problema">
<div class="ic">${splashIco('alert', 20)}</div>
<div class="titulo" id="tFatal">La app no pudo iniciar</div>
<p class="texto" id="fatalMsg"></p>
<details><summary>${splashIco('right', 12)}Detalle técnico</summary><div id="fatalDetail"></div></details>
<div class="botones"><button class="sec" id="btnFatalCopy">Copiar el detalle</button><button class="prim" id="btnFatalQuit">Cerrar</button></div>
</div></div>
<script>
var ipc=require('electron').ipcRenderer;
function mostrar(id){['vLoading','vOffline','vUpdateError','vFatal'].forEach(function(v){var n=document.getElementById(v);if(n)n.style.display=(v===id?'flex':'none');});}
document.getElementById('btnContinue').addEventListener('click',function(){ipc.send('splash-decision','continue');});
document.getElementById('btnQuit').addEventListener('click',function(){ipc.send('splash-decision','quit');});
document.getElementById('btnQuitUpdate').addEventListener('click',function(){ipc.send('splash-update-error','quit');});
document.getElementById('btnContinueUpdate').addEventListener('click',function(){ipc.send('splash-update-error','continue');});
document.getElementById('btnFatalCopy').addEventListener('click',function(){ipc.send('splash-fatal','copiar');});
document.getElementById('btnFatalQuit').addEventListener('click',function(){ipc.send('splash-fatal','cerrar');});
</script></body></html>`;
}

function createSplashWindow() {
  const tema = leerTemaArranque();
  const win = new BrowserWindow({
    width: 440,
    height: 290,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    center: true,
    backgroundColor: SPLASH_TEMAS[tema].bg,
    skipTaskbar: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    },
    show: false
  });
  win.setMenu(null);
  const html = buildSplashHtml(tema);
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  win.once('ready-to-show', () => {
    // Setea la versión actual abajo del splash apenas el DOM esté listo.
    const v = app.getVersion();
    win.webContents.executeJavaScript(
      `(function(){var el=document.getElementById('splashVersion');if(el)el.textContent=${JSON.stringify('Versión ' + v)};})();`
    ).catch(() => {});
    win.show();
  });
  return win;
}

function splashAlive() {
  return splashWin && !splashWin.isDestroyed();
}

function splashJs(codigo) {
  if (!splashAlive()) return;
  splashWin.webContents.executeJavaScript(codigo).catch(() => {});
}

// El mensaje de la linea de estado. Con `percent` se ve la barra con su porcentaje (descarga e
// instalacion); sin el, la barra fina que avanza sola. `nota`, si viene, es la frase de abajo.
// Los textos viajan con JSON.stringify: comillas, barras y saltos de linea llegan intactos.
function updateSplashMessage(msg, percent, nota) {
  let js = `(function(){var m=document.getElementById('splashMsg');if(m)m.textContent=${JSON.stringify(String(msg || ''))};`;
  js += `var w=document.getElementById('barWrap');var i=document.getElementById('barIndet');`;
  if (typeof percent === 'number' && percent >= 0) {
    const p = Math.max(0, Math.min(100, Math.round(percent)));
    js += `if(w)w.classList.add('show');if(i)i.style.display='none';`;
    js += `var bar=document.getElementById('splashBar');if(bar)bar.style.width='${p}%';`;
    js += `var pct=document.getElementById('splashPct');if(pct)pct.textContent='${p} %';`;
  } else {
    js += `if(w)w.classList.remove('show');if(i)i.style.display='';`;
  }
  if (nota !== undefined) js += `var c=document.getElementById('countdown');if(c)c.textContent=${JSON.stringify(String(nota))};`;
  js += `})();`;
  splashJs(js);
}

function updateSplashCountdown(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const nota = s > 0 ? `Si no responde en ${s} s, podrás seguir sin conexión.` : '';
  splashJs(`(function(){var c=document.getElementById('countdown');if(c)c.textContent=${JSON.stringify(nota)};})();`);
}

function mostrarVistaSplash(id, foco) {
  splashJs(`(function(){mostrar(${JSON.stringify(id)});${foco ? `var b=document.getElementById(${JSON.stringify(foco)});if(b)b.focus();` : ''}})();`);
}

function showUpdateErrorInSplash(version) {
  return new Promise((resolve) => {
    if (!splashAlive()) return resolve('quit');
    const titulo = version ? `No se pudo instalar la versión ${version}` : 'No se pudo instalar la versión nueva';
    splashJs(`(function(){var t=document.getElementById('tUpdate');if(t)t.textContent=${JSON.stringify(titulo)};})();`);
    // El boton principal es el seguro: cerrar y reintentar.
    mostrarVistaSplash('vUpdateError', 'btnQuitUpdate');
    ipcMain.once('splash-update-error', (_, choice) => {
      if (choice === 'continue' && splashAlive()) {
        // Volver a la vista de carga antes de caer a FASE 4b.
        mostrarVistaSplash('vLoading');
        updateSplashMessage('Abriendo tus datos', undefined, '');
      }
      resolve(choice === 'continue' ? 'continue' : 'quit');
    });
  });
}

function showOfflineDecisionInSplash() {
  return new Promise((resolve) => {
    if (!splashAlive()) return resolve('quit');
    // Sin conexion lo seguro es seguir con la version instalada: Continuar es el principal.
    mostrarVistaSplash('vOffline', 'btnContinue');
    ipcMain.once('splash-decision', (_, choice) => {
      if (choice === 'continue' && splashAlive()) {
        mostrarVistaSplash('vLoading');
        updateSplashMessage('Abriendo tus datos', undefined, '');
      }
      resolve(choice === 'continue' ? 'continue' : 'quit');
    });
  });
}

// ERROR GRAVE: la base no abre (unidad desconectada, archivo bloqueado o dañado) o el puerto esta
// ocupado (otra copia de la app abierta). Antes el arranque se quedaba en "Iniciando" para siempre;
// ahora lo dice, con el detalle tecnico para copiar, y se sale al cerrar.
function describirFalloArranque(err) {
  const code = (err && err.code) || '';
  const msg = (err && err.message) || String(err || 'desconocido');
  if (err && err.fase === 'puerto') {
    return {
      texto: code === 'EADDRINUSE'
        ? `Otro programa está usando el puerto ${PORT}. Puede que Control TC ya esté abierta: ciérrala y vuelve a abrirla.`
        : `No se pudo abrir el puerto ${PORT} que usa la app.`,
      detalle: `${code || 'ERROR'} · 127.0.0.1:${PORT}`,
    };
  }
  let ruta = '';
  try { ruta = getDbPath(); } catch (_) {}
  const deAcceso = /^SQLITE_(CANTOPEN|BUSY|LOCKED|READONLY|PERM|IOERR|NOTADB)/.test(code) ||
    /unable to open database|directory does not exist|ENOENT|EACCES|EPERM|EBUSY/i.test(msg);
  return {
    texto: deAcceso
      ? 'No se pudo abrir la base de datos. Puede estar en una unidad desconectada o en uso por otro programa. Tus datos no se tocaron.'
      : 'Ocurrió un error al abrir tus datos. Cierra la app y vuelve a abrirla; si se repite, copia el detalle.',
    detalle: (code ? code + ' · ' : '') + msg + (ruta ? ' · ' + ruta : ''),
  };
}

function showFatalInSplash(err) {
  return new Promise((resolve) => {
    const f = describirFalloArranque(err);
    console.log('[Arranque] error grave:', f.detalle);
    if (!splashAlive()) {
      dialog.showErrorBox('La app no pudo iniciar', f.texto + '\n\n' + f.detalle);
      return resolve();
    }
    splashJs(`(function(){var m=document.getElementById('fatalMsg');if(m)m.textContent=${JSON.stringify(f.texto)};var d=document.getElementById('fatalDetail');if(d)d.textContent=${JSON.stringify(f.detalle)};})();`);
    mostrarVistaSplash('vFatal', 'btnFatalQuit');
    let listo = false;
    const fin = () => { if (listo) return; listo = true; ipcMain.removeListener('splash-fatal', alElegir); resolve(); };
    const alElegir = (_, accion) => {
      if (accion === 'copiar') {
        clipboard.writeText(f.detalle);
        splashJs(`(function(){var b=document.getElementById('btnFatalCopy');if(b)b.textContent='Copiado';})();`);
        return;
      }
      fin();
    };
    ipcMain.on('splash-fatal', alElegir);
    // Si la ventana se cierra por otra via (Alt+F4), tambien se sale.
    splashWin.once('closed', fin);
  });
}

// ═══════════════════════════════════════════════════════════════════
// FASE 3 — Update check (Win: autoUpdater, Mac: GitHub API)
// ═══════════════════════════════════════════════════════════════════
function compareVersions(a, b) {
  const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, {
      headers: {
        'User-Agent': 'control-tc',
        'Accept': 'application/vnd.github+json'
      }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return httpsGetJson(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => body += c);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function checkMacUpdateAvailable() {
  try {
    const json = await httpsGetJson(`https://api.github.com/repos/${GH_REPO}/releases/latest`);
    const latestTag = String(json.tag_name || '').replace(/^v/, '');
    const currentVer = app.getVersion();
    if (latestTag && compareVersions(latestTag, currentVer) > 0) {
      macUpdateVersion = latestTag;
      pendingUpdateVersion = latestTag;
      return 'install';
    }
    return 'skip';
  } catch (e) {
    // Error de red (sin internet, DNS roto, etc) → tratar como 'timeout' para que
    // aparezca la vista offline en vez de saltar silenciosamente al arranque.
    console.log('Mac update check error (treating as offline):', e.message);
    return 'timeout';
  }
}

function checkWindowsUpdateAvailable() {
  return new Promise((resolve) => {
    let autoUpdater;
    try {
      autoUpdater = require('electron-updater').autoUpdater;
    } catch (e) {
      return resolve('skip');
    }
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;

    let settled = false;
    const onAvail = (info) => {
      if (settled) return;
      settled = true;
      pendingUpdateVersion = info && info.version;
      cleanup();
      resolve('install');
    };
    const onNotAvail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve('skip');
    };
    const onErr = (err) => {
      if (settled) return;
      settled = true;
      // Error de red / 404 / latest.yml ausente → tratar como 'timeout' para que
      // aparezca la vista offline en vez de saltar silenciosamente al arranque.
      console.log('Win update check error (treating as offline):', err && err.message);
      cleanup();
      resolve('timeout');
    };
    function cleanup() {
      autoUpdater.removeListener('update-available', onAvail);
      autoUpdater.removeListener('update-not-available', onNotAvail);
      autoUpdater.removeListener('error', onErr);
    }
    autoUpdater.on('update-available', onAvail);
    autoUpdater.on('update-not-available', onNotAvail);
    autoUpdater.on('error', onErr);
    autoUpdater.checkForUpdates().catch(onErr);
  });
}

async function checkForUpdatesAtBoot() {
  if (!app.isPackaged) {
    // Dev mode: salta el check
    return 'skip';
  }

  // Countdown visual paralelo al check
  const startedAt = Date.now();
  updateSplashCountdown(BOOT_UPDATE_TIMEOUT_MS / 1000);
  const countdownTimer = setInterval(() => {
    const remaining = Math.max(0, BOOT_UPDATE_TIMEOUT_MS - (Date.now() - startedAt));
    updateSplashCountdown(remaining / 1000);
    if (remaining <= 0) clearInterval(countdownTimer);
  }, 1000);

  const checkPromise = (process.platform === 'darwin')
    ? checkMacUpdateAvailable()
    : checkWindowsUpdateAvailable();

  const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve('timeout'), BOOT_UPDATE_TIMEOUT_MS));

  const decision = await Promise.race([checkPromise, timeoutPromise]);
  clearInterval(countdownTimer);
  return decision;
}

// ═══════════════════════════════════════════════════════════════════
// FASE 4a — Descargar + instalar update (NO toca BD)
// ═══════════════════════════════════════════════════════════════════

// Variante de macDownloadAndInstall para boot: reporta progreso al splash
// (no al mainWindow porque no existe) y retorna Promise<boolean>.
function macDownloadAndInstallAtBoot(version) {
  return new Promise((resolve) => {
    const zipUrl = `https://github.com/${GH_REPO}/releases/download/v${version}/Instalador-Mac-${version}.zip`;
    const tmpDir = path.join(os.tmpdir(), 'cc-update-' + Date.now());
    const zipPath = path.join(tmpDir, 'update.zip');

    try { fs.mkdirSync(tmpDir, { recursive: true }); } catch (_) {}
    updateSplashMessage(`Descargando la versión ${version}`, 0, '');

    httpsGet(zipUrl).then((res) => {
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let downloaded = 0;
      const file = fs.createWriteStream(zipPath);
      res.on('data', (chunk) => {
        downloaded += chunk.length;
        if (total > 0) {
          const pct = Math.round((downloaded / total) * 100);
          updateSplashMessage(`Descargando la versión ${version}`, pct);
        }
      });
      res.pipe(file);
      file.on('finish', () => {
        file.close();
        try {
          updateSplashMessage(`Instalando la versión ${version}`, 100, 'La app se reinicia sola al terminar.');
          execSync(`unzip -o -q "${zipPath}" -d "${tmpDir}"`);
          const extractedApp = path.join(tmpDir, 'Control TC.app');
          if (!fs.existsSync(extractedApp)) {
            console.log('Mac update: app not found in zip');
            return resolve(false);
          }
          execSync(`xattr -cr "${extractedApp}"`);
          const appPath = path.dirname(path.dirname(path.dirname(app.getAppPath())));
          const scriptPath = path.join(tmpDir, 'update.sh');
          const script = `#!/bin/bash
sleep 2
rm -rf "${appPath}"
cp -R "${extractedApp}" "${appPath}"
xattr -cr "${appPath}"
open "${appPath}"
rm -rf "${tmpDir}"
`;
          fs.writeFileSync(scriptPath, script, { mode: 0o755 });
          exec(`bash "${scriptPath}"`);
          setTimeout(() => { app.quit(); }, 500);
          resolve(true);
        } catch (err) {
          console.log('Mac install error:', err.message);
          try { fs.rmSync(tmpDir, { recursive: true }); } catch (_) {}
          resolve(false);
        }
      });
      file.on('error', (err) => {
        console.log('Mac file write error:', err.message);
        try { fs.rmSync(tmpDir, { recursive: true }); } catch (_) {}
        resolve(false);
      });
    }).catch((err) => {
      console.log('Mac download error:', err.message);
      try { fs.rmSync(tmpDir, { recursive: true }); } catch (_) {}
      resolve(false);
    });
  });
}

function winDownloadAndInstallAtBoot() {
  return new Promise((resolve) => {
    let autoUpdater;
    try {
      autoUpdater = require('electron-updater').autoUpdater;
    } catch (e) {
      return resolve(false);
    }

    const onProgress = (p) => {
      const pct = Math.round((p && p.percent) || 0);
      const v = pendingUpdateVersion || '';
      updateSplashMessage(`Descargando la versión ${v}`, pct);
    };
    const onDownloaded = () => {
      cleanup();
      updateSplashMessage(`Instalando la versión ${pendingUpdateVersion || ''}`, 100, 'La app se reinicia sola al terminar.');
      // quitAndInstall mata la app — el resolve(true) puede no llegar a procesarse,
      // pero lo emitimos por completitud.
      setTimeout(() => {
        try { autoUpdater.quitAndInstall(false, true); } catch (_) {}
        resolve(true);
      }, 400);
    };
    const onErr = (err) => {
      console.log('Win download error:', err && err.message);
      cleanup();
      resolve(false);
    };
    function cleanup() {
      autoUpdater.removeListener('download-progress', onProgress);
      autoUpdater.removeListener('update-downloaded', onDownloaded);
      autoUpdater.removeListener('error', onErr);
    }

    autoUpdater.on('download-progress', onProgress);
    autoUpdater.on('update-downloaded', onDownloaded);
    autoUpdater.on('error', onErr);

    autoUpdater.downloadUpdate().catch(onErr);
  });
}

// ═══════════════════════════════════════════════════════════════════
// IPC HANDLERS (sin cambios — se registran ANTES de whenReady)
// ═══════════════════════════════════════════════════════════════════
ipcMain.handle('get-version', () => app.getVersion());
// El tema que elige el usuario, para que el PROXIMO arranque se dibuje igual (ver leerTemaArranque).
ipcMain.on('tema-cambiado', (_, tema) => guardarTemaArranque(tema));

ipcMain.handle('backup-db', async () => {
  const { filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Guardar Backup',
    defaultPath: `backup_tarjeta_${new Date().toISOString().slice(0, 10)}.db`,
    filters: [{ name: 'SQLite Database', extensions: ['db'] }]
  });
  if (!filePath) return { ok: false, cancelled: true };
  try {
    db.backup(filePath);
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('restore-db', async () => {
  const { filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Restaurar Backup',
    filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    properties: ['openFile']
  });
  if (!filePaths || filePaths.length === 0) return { ok: false, cancelled: true };
  try {
    const dbPath = db.name;
    db.close();
    fs.copyFileSync(filePaths[0], dbPath);

    // Aplicar migraciones idempotentes para que un backup de una versión anterior
    // de la app reciba las columnas que se hayan agregado en versiones posteriores
    // (es_internacional, intereses_intl, monto_bolsillo, franquicia, etc.).
    // initDb usa CREATE TABLE IF NOT EXISTS y try/catch + ALTER TABLE ADD COLUMN,
    // por lo que es seguro correr sobre cualquier estado de schema.
    db = initDb(dbPath);
    db.close(); // cerramos la conexión de main; el backend usa la suya.

    return {
      ok: true,
      msg: 'Base de datos restaurada y schema actualizado. La app se reiniciará para que los cambios surtan efecto.',
      needsRestart: true
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('get-db-location', () => {
  const currentPath = getDbPath();
  const defaultPath = path.join(DEFAULT_DB_DIR, 'data.db');
  return { currentPath, defaultPath, isDefault: currentPath === defaultPath };
});

ipcMain.handle('move-db', async () => {
  const { filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar carpeta destino para la base de datos',
    properties: ['openDirectory']
  });
  if (!filePaths || filePaths.length === 0) return { ok: false, cancelled: true };

  const currentDbPath = getDbPath();
  const newDbPath = path.join(filePaths[0], 'data.db');

  if (currentDbPath === newDbPath) return { ok: false, error: 'La BD ya está en esa ubicación.' };

  try {
    if (db) db.close();
    fs.mkdirSync(filePaths[0], { recursive: true });

    if (fs.existsSync(newDbPath)) {
      fs.unlinkSync(currentDbPath);
    } else {
      fs.copyFileSync(currentDbPath, newDbPath);
      fs.unlinkSync(currentDbPath);
    }

    fs.mkdirSync(DEFAULT_DB_DIR, { recursive: true });
    fs.writeFileSync(getDbConfigPath(), JSON.stringify({ dbPath: newDbPath }), 'utf8');
    return { ok: true, newPath: newDbPath, existed: fs.existsSync(newDbPath) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('relaunch-app', () => {
  app.relaunch();
  app.exit(0);
});

ipcMain.handle('restore-db-location', async () => {
  const currentDbPath = getDbPath();
  const defaultPath = path.join(DEFAULT_DB_DIR, 'data.db');

  if (currentDbPath === defaultPath) return { ok: false, error: 'La BD ya está en la ubicación original.' };

  try {
    if (db) db.close();
    fs.mkdirSync(DEFAULT_DB_DIR, { recursive: true });
    fs.copyFileSync(currentDbPath, defaultPath);
    fs.unlinkSync(currentDbPath);
    const configPath = getDbConfigPath();
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    return { ok: true, newPath: defaultPath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ═══════════════════════════════════════════════════════════════════
// IA Asistente — credenciales (IPC puro, safeStorage; NUNCA por HTTP ni a la BD)
// ═══════════════════════════════════════════════════════════════════
// La API key se cifra con el keychain del SO (safeStorage) en ia_secret.bin.
// provider/model (no secretos) van en ia_config.json. Ambos en DEFAULT_DB_DIR
// (%APPDATA%\CreditCardManager), junto a db_location.json — NO dentro de la BD,
// que se respalda y se mueve.
const IA_SECRET_PATH = path.join(DEFAULT_DB_DIR, 'ia_secret.bin');
const IA_CONFIG_PATH = path.join(DEFAULT_DB_DIR, 'ia_config.json');

function iaEncryptionAvailable() {
  try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; }
}

function readIaConfigFile() {
  try {
    if (fs.existsSync(IA_CONFIG_PATH)) return JSON.parse(fs.readFileSync(IA_CONFIG_PATH, 'utf8')) || {};
  } catch (_) { /* archivo corrupto → tratar como vacío */ }
  return {};
}

function iaHasKey() {
  try { return fs.existsSync(IA_SECRET_PATH) && fs.statSync(IA_SECRET_PATH).size > 0; }
  catch (_) { return false; }
}

// Descifra la API key on-demand. Se inyecta al backend vía createApp (FASE 4b).
// Devuelve null si no hay key o si el cifrado no está disponible. La key vive en
// memoria del main process solo durante la llamada a la IA; nunca se loguea ni se
// envía al frontend.
function readIaKey() {
  try {
    if (!iaEncryptionAvailable() || !iaHasKey()) return null;
    return safeStorage.decryptString(fs.readFileSync(IA_SECRET_PATH));
  } catch (e) {
    console.log('readIaKey error:', e && e.message);
    return null;
  }
}

ipcMain.handle('ia-get-config', () => {
  const cfg = readIaConfigFile();
  let provider = cfg.provider || null;
  // El modo Demo ya NO se persiste (es de sesión). Si quedó 'mock' guardado por una
  // versión anterior, se trata como "no configurado" → el frontend muestra el tutorial.
  if (provider === 'mock') provider = null;
  return {
    provider: provider,
    model: cfg.model || '',
    hasKey: iaHasKey(),
    encryptionAvailable: iaEncryptionAvailable()
  };
});

// Guarda provider/model siempre; cifra la key solo si viene una nueva no vacía.
ipcMain.handle('ia-save-key', (_, payload) => {
  const { provider, model, key } = payload || {};
  try {
    fs.mkdirSync(DEFAULT_DB_DIR, { recursive: true });
    const cfg = readIaConfigFile();
    if (provider !== undefined) cfg.provider = provider;
    if (model !== undefined) cfg.model = model;
    fs.writeFileSync(IA_CONFIG_PATH, JSON.stringify(cfg), 'utf8');
    if (key && String(key).trim()) {
      if (!iaEncryptionAvailable()) {
        return { ok: false, error: 'El cifrado seguro del sistema no está disponible en este equipo.' };
      }
      fs.writeFileSync(IA_SECRET_PATH, safeStorage.encryptString(String(key).trim()));
    }
    return { ok: true, hasKey: iaHasKey() };
  } catch (e) {
    return { ok: false, error: e && e.message };
  }
});

// Borra solo la credencial; conserva provider/model como preferencia del usuario.
ipcMain.handle('ia-clear-key', () => {
  try {
    if (fs.existsSync(IA_SECRET_PATH)) fs.unlinkSync(IA_SECRET_PATH);
    return { ok: true, hasKey: false };
  } catch (e) {
    return { ok: false, error: e && e.message };
  }
});

// Abre un enlace en el navegador del sistema (tutorial de API keys). Solo https.
ipcMain.handle('open-external', (_, url) => {
  try {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) { shell.openExternal(url); return { ok: true }; }
    return { ok: false, error: 'URL no válida' };
  } catch (e) {
    return { ok: false, error: e && e.message };
  }
});

// ═══════════════════════════════════════════════════════════════════
// Auto-updater post-boot (alimenta el banner in-app de la sección Configurador)
// ═══════════════════════════════════════════════════════════════════
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return httpsGet(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      resolve(res);
    }).on('error', reject);
  });
}

function macDownloadAndInstall(version) {
  const zipUrl = `https://github.com/${GH_REPO}/releases/download/v${version}/Instalador-Mac-${version}.zip`;
  const tmpDir = path.join(os.tmpdir(), 'cc-update-' + Date.now());
  const zipPath = path.join(tmpDir, 'update.zip');

  fs.mkdirSync(tmpDir, { recursive: true });
  if (mainWindow) mainWindow.webContents.send('download-progress', { percent: 0 });

  httpsGet(zipUrl).then((res) => {
    const total = parseInt(res.headers['content-length'] || '0', 10);
    let downloaded = 0;
    const file = fs.createWriteStream(zipPath);

    res.on('data', (chunk) => {
      downloaded += chunk.length;
      if (total > 0 && mainWindow) {
        mainWindow.webContents.send('download-progress', { percent: Math.round((downloaded / total) * 100) });
      }
    });

    res.pipe(file);
    file.on('finish', () => {
      file.close();
      try {
        execSync(`unzip -o -q "${zipPath}" -d "${tmpDir}"`);
        const extractedApp = path.join(tmpDir, 'Control TC.app');
        if (!fs.existsSync(extractedApp)) {
          console.log('Mac update: app not found in zip');
          return;
        }
        execSync(`xattr -cr "${extractedApp}"`);
        const appPath = path.dirname(path.dirname(path.dirname(app.getAppPath())));
        const scriptPath = path.join(tmpDir, 'update.sh');
        const script = `#!/bin/bash
sleep 2
rm -rf "${appPath}"
cp -R "${extractedApp}" "${appPath}"
xattr -cr "${appPath}"
open "${appPath}"
rm -rf "${tmpDir}"
`;
        fs.writeFileSync(scriptPath, script, { mode: 0o755 });
        macUpdateScript = scriptPath;
        if (mainWindow) mainWindow.webContents.send('update-downloaded');
      } catch (err) {
        console.log('Mac update error:', err.message);
        try { fs.rmSync(tmpDir, { recursive: true }); } catch(_) {}
      }
    });
  }).catch((err) => {
    console.log('Mac download error:', err.message);
    try { fs.rmSync(tmpDir, { recursive: true }); } catch(_) {}
  });
}

function setupAutoUpdater() {
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', (info) => {
      macUpdateVersion = info.version;
      if (mainWindow) mainWindow.webContents.send('update-available', info);
    });

    autoUpdater.on('download-progress', (progress) => {
      if (mainWindow) mainWindow.webContents.send('download-progress', progress);
    });

    autoUpdater.on('update-downloaded', () => {
      if (mainWindow) mainWindow.webContents.send('update-downloaded');
    });

    autoUpdater.on('error', (err) => {
      if (process.platform === 'darwin') return;
      console.log('Update error:', err.message);
    });

    ipcMain.handle('download-update', () => {
      if (process.platform === 'darwin' && macUpdateVersion) {
        macDownloadAndInstall(macUpdateVersion);
        return;
      }
      autoUpdater.downloadUpdate();
    });

    ipcMain.handle('install-update', () => {
      if (process.platform === 'darwin' && macUpdateScript) {
        exec(`bash "${macUpdateScript}"`);
        setTimeout(() => { app.quit(); }, 500);
        return;
      }
      autoUpdater.quitAndInstall(false, true);
    });

    // IPC opcional para chequeo manual desde la UI (no expuesto aún en preload;
    // queda cableado para usos futuros desde Configurador → "Buscar actualizaciones").
    ipcMain.handle('check-for-updates', () => {
      try { autoUpdater.checkForUpdates().catch(() => {}); } catch (_) {}
      return true;
    });
    // El chequeo automático post-boot fue ELIMINADO — ahora el chequeo es
    // boot-blocking en checkForUpdatesAtBoot(). Esto evita que código viejo
    // tenga la chance de tocar la BD antes de instalar una corrección crítica.
  } catch (e) {
    console.log('Auto-updater not available (dev mode):', e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════
// Orquestador del boot — 4 fases
// ═══════════════════════════════════════════════════════════════════
app.whenReady().then(async () => {
  // FASE 2: splash inmediato (BD intacta — startBackend NO se ha llamado)
  splashWin = createSplashWindow();

  // FASE 3: update check con timeout 60s
  const decision = await checkForUpdatesAtBoot();

  if (decision === 'install') {
    // FASE 4a: descargar + instalar (NO toca BD)
    const version = pendingUpdateVersion || '';
    updateSplashMessage(`Descargando la versión ${version}`, 0, '');
    let ok;
    if (process.platform === 'darwin') {
      ok = await macDownloadAndInstallAtBoot(version);
    } else {
      ok = await winDownloadAndInstallAtBoot();
    }
    if (ok) {
      // El proceso de instalación reinicia/reemplaza la app. No continuamos.
      return;
    }
    // FASE 4a falló. Damos al usuario la opción de cerrar y reintentar (default,
    // recomendado por seguridad de datos) o continuar bajo su propio riesgo —
    // útil cuando el servidor de releases tiene un problema temporal y el
    // usuario necesita usar la app igual.
    const choice = await showUpdateErrorInSplash(version);
    if (choice === 'quit') {
      app.quit();
      return;
    }
    // choice === 'continue' → cae a FASE 4b con la versión actual.
  } else if (decision === 'timeout') {
    // FASE 4-OFFLINE: usuario decide
    const choice = await showOfflineDecisionInSplash();
    if (choice === 'quit') {
      app.quit();
      return;
    }
    // 'continue' → cae a FASE 4b
  }
  // decision === 'skip' o el usuario eligió continuar → FASE 4b

  // FASE 4b: AHORA SÍ se conecta la BD
  updateSplashMessage('Abriendo tus datos', undefined, 'Todo en orden: la app aparece en un momento.');
  try {
    await startBackend();
  } catch (err) {
    // ERROR GRAVE: se cierra lo que alcanzo a abrirse y se muestra la vista de error del splash, con
    // el detalle para copiar. Al elegir "Cerrar" (o cerrar la ventana), la app sale.
    try { if (server) server.close(); } catch (_) {}
    try { if (db) db.close(); } catch (_) {}
    server = null; db = null;
    await showFatalInSplash(err);
    app.quit();
    return;
  }
  createWindow();
  setupAutoUpdater();   // listeners + IPC handlers para el banner in-app

  // Esperar a que la ventana principal esté lista (HTML cargado), luego cerrar
  // el splash y RECIÉN AHÍ mostrar/maximizar el mainWindow. Esto evita que la
  // ventana maximizada aparezca encima del splash y le robe foco visual.
  await new Promise((resolve) => {
    if (!mainWindow) return resolve();
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    mainWindow.once('ready-to-show', finish);
    setTimeout(finish, 5000); // fallback hard cap
  });

  if (splashAlive()) { splashWin.close(); }
  splashWin = null;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.maximize();
    mainWindow.show();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (server) server.close();
  if (db) db.close();
  app.quit();
});
