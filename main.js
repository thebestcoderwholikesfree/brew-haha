const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');

let serverInfo = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1100, height: 780, minWidth: 900, minHeight: 650,
    backgroundColor: '#1e1411',
    title: 'Brew-Haha: Chaos Café',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'client', 'index.html'));
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      e.preventDefault();
    }
  });
}

// "Host on this PC": run the game server inside the app
ipcMain.handle('host-local', async () => {
  const srv = require('./server/server.js');
  if (!serverInfo) serverInfo = await srv.start(3000);
  return { port: serverInfo.port, ips: srv.lanIPs() };
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
});
app.on('window-all-closed', () => app.quit());