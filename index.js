'use strict';

const os = require('os');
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
    Logger.panel(`Fatal startup error: ${err.message}`, 'ERROR');
    Logger.close();
    process.exit(1);
});
