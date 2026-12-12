'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function loadDotEnv(envPath) {
    if (!envPath || !fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
    for (const rawLine of raw.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
        const eqIndex = line.indexOf('=');
        if (eqIndex <= 0) continue;

        const key = line.slice(0, eqIndex).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || process.env[key] !== undefined) continue;

        let val = line.slice(eqIndex + 1).trim();
        const isQuoted =
            (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
            (val.startsWith("'") && val.endsWith("'") && val.length >= 2);
        if (isQuoted) {
            val = val.slice(1, -1);
        } else {
            const commentIdx = val.search(/\s+#/);
            if (commentIdx !== -1) val = val.slice(0, commentIdx).trim();
        }
        process.env[key] = val;
    }
}

loadDotEnv(path.join(process.cwd(), '.env'));
if (path.resolve(process.cwd()) !== path.resolve(__dirname)) {
    loadDotEnv(path.join(__dirname, '.env'));
}

const db = require('./core/db');
const auth = require('./core/auth');
const botManager = require('./core/botManager');
const webServer = require('./core/webServer');
const Logger = require('./core/logger');

let isShuttingDown = false;

function getLocalIPv4Addresses() {
    const interfaces = os.networkInterfaces();
    const addresses = [];
    for (const ifaceList of Object.values(interfaces)) {
        if (!Array.isArray(ifaceList)) continue;
        for (const info of ifaceList) {
            if (info && info.family === 'IPv4' && !info.internal) {
                addresses.push(info.address);
            }
        }
    }
    return addresses;
}

async function gracefulShutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;

    Logger.panel(`Received ${signal}. Shutting down gracefully...`, 'WARNING');

    try {
        await webServer.stop();
    } catch (err) {
        Logger.panel(`Error stopping web server: ${err.message}`, 'ERROR');
    }

    try {
        await botManager.shutdown();
    } catch (err) {
        Logger.panel(`Error during bot shutdown: ${err.message}`, 'ERROR');
    }

    try {
        db.close();
    } catch (err) {
        Logger.panel(`Error closing database: ${err.message}`, 'ERROR');
    }

    Logger.close();
    process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

async function handleResetPassword() {
    await db.init();
    db.disablePassword();
    db.setSetting('auth_setup_completed', '0');
    db.close();
    Logger.panel('Panel password cleared. Start the app to run initial setup with a new Setup Key.', 'SUCCESS');
    Logger.close();
    process.exit(0);
}

async function main() {
    if (process.argv.includes('--reset-password')) {
        await handleResetPassword();
        return;
    }

    await db.init();
    botManager.init();

    const setupKey = auth.initSetupKey();
    const { host, port } = await webServer.start();

    Logger.panel(`Web panel running at http://localhost:${port} (listening on ${host}:${port})`, 'PANEL');

    if (host === '0.0.0.0') {
        const ips = getLocalIPv4Addresses();
        if (ips.length > 0) {
            Logger.panel(`Remote / LAN URL(s): ${ips.map(ip => `http://${ip}:${port}`).join(', ')}`, 'INFO');
        }
    }

    if (setupKey) {
        Logger.panel(`First-time Setup Key: ${setupKey}`, 'WARNING');
        Logger.panel('Open the web panel and enter this key to configure optional password protection.', 'INFO');
    } else if (!db.getAuthState().enabled) {
        Logger.panel('Password protection is disabled. Enable it in Settings before exposing publicly.', 'WARNING');
    } else {
        Logger.panel('Password protection is enabled.', 'SUCCESS');
    }
}

main().catch((err) => {
    if (err && err.code === 'EADDRINUSE') {
        Logger.panel(
            `Port ${err.port || ''} is already in use. Set PORT=<port> in .env or switch the port in Settings.`,
            'ERROR',
        );
    } else {
        Logger.panel(`Fatal startup error: ${err.message}`, 'ERROR');
    }
    Logger.close();
    process.exit(1);
});
