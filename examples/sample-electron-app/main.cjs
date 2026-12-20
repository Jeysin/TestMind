const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const VARIANT = process.env.TESTMIND_VARIANT || 'normal';

let mainWindow = null;
let detailWindow = null;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1024,
    height: 720,
    title: 'TestMind 示例应用',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer.html'), {
    query: { variant: VARIANT },
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function openDetailWindow() {
  if (detailWindow && !detailWindow.isDestroyed()) {
    detailWindow.focus();
    return;
  }
  detailWindow = new BrowserWindow({
    width: 520,
    height: 360,
    title: '待办详情',
    parent: mainWindow ?? undefined,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });
  detailWindow.loadFile(path.join(__dirname, 'detail.html'), {
    query: { variant: VARIANT },
  });
  detailWindow.on('closed', () => {
    detailWindow = null;
  });
}

ipcMain.on('open-detail', () => openDetailWindow());
ipcMain.on('close-detail', () => {
  if (detailWindow && !detailWindow.isDestroyed()) detailWindow.close();
});

app.whenReady().then(() => {
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
