'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');

const db = require('./db');
const state = require('./state');
const auth = require('./auth');
const Logger = require('./logger');
const botManager = require('./botManager');

const SSE_THROTTLE_MS = 100;
const SSE_TICK_MS = 1000;

const MAX_BULK_TOKENS = 500;

function maskToken(token) {
    if (typeof token !== 'string' || token.length <= 12) {
        return '••••••••';
    }
    return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

function parsePositiveId(raw) {
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function mapErrorStatus(err) {
    switch (err?.code) {
        case 'NOT_FOUND':
            return 404;
        case 'DUPLICATE_TOKEN':
        case 'DUPLICATE_CHANNEL':
        case 'INVALID_STATE':
            return 409;
        case 'INVALID_TOKEN':
        case 'INVALID_CHANNEL':
        case 'INVALID_INTERVAL':
        case 'INVALID_PORT':
        case 'NO_CHANNELS':
        case 'NO_TOKENS':
        case 'NO_VALID_TOKENS':
        case 'INVALID_PASSWORD':
        case 'TOO_MANY_TOKENS':
            return 400;
        case 'UNAUTHORIZED':
        case 'INVALID_CREDENTIALS':
            return 401;
        case 'SETUP_REQUIRED':
        case 'FORBIDDEN':
            return 403;
        case 'RATE_LIMITED':
            return 429;
        default:
            return 500;
    }
}

class WebServer {
    constructor({
        bot = botManager,
        authMgr = auth,
        publicDir = path.join(__dirname, '..', 'public'),
    } = {}) {
        this._bot = bot;
        this._auth = authMgr;
        this._publicDir = publicDir;
        this._app = null;
        this._server = null;
        this._host = '0.0.0.0';
        this._port = 3000;
        this._sseClients = new Set();
        this._stateHandler = null;
        this._broadcastTimer = null;
        this._tickTimer = null;
    }

    _buildSnapshot() {
        const snap = this._bot.getSnapshot();
        const dbTokens = db.getTokens();
        const tokenById = new Map(dbTokens.map(t => [t.id, t]));

        const accounts = snap.accounts.map(acc => {
            const dbRow = tokenById.get(acc.id);
            return {
                id: acc.id,
                maskedToken: dbRow ? maskToken(dbRow.token) : '••••••••',
                username: acc.username,
                avatarUrl: acc.avatarUrl || (dbRow ? dbRow.avatarUrl : null),
                status: acc.status,
                lastError: acc.lastError,
                messageCount: acc.messageCount,
                lastChannelId: acc.lastChannelId,
                lastMessageTime: acc.lastMessageTime,
                createdAt: dbRow ? dbRow.createdAt : null,
            };
        });

        const authState = db.getAuthState();
        return {
            ...snap,
            accounts,
            panel: this._getPanelSettings(snap.config.port, authState.enabled),
        };
    }

    _getPanelSettings(configPort, passwordEnabled) {
        return {
            port: configPort,
            effectivePort: this._port,
            portRestartRequired: configPort !== this._port,
            host: this._host,
            passwordEnabled,
        };
    }

    _sendError(res, err) {
        const status = mapErrorStatus(err);
        if (status === 429 && err.retryAfter) {
            res.setHeader('Retry-After', String(err.retryAfter));
        }
        res.status(status).json({
            error: err.message || 'Internal server error.',
            code: err.code || 'INTERNAL_ERROR',
        });
    }

    _requireAuth(req, res, next) {
        const authState = db.getAuthState();
        if (!authState.setupCompleted) {
            return res.status(403).json({
                error: 'Initial setup required.',
                code: 'SETUP_REQUIRED',
            });
        }
        if (!this._auth.isRequestAuthenticated(req)) {
            return res.status(401).json({
                error: 'Authentication required.',
                code: 'UNAUTHORIZED',
            });
        }
        return next();
    }

    _broadcastSnapshot() {
        if (this._sseClients.size === 0) return;

        const payload = `event: snapshot\ndata: ${JSON.stringify(this._buildSnapshot())}\n\n`;
        for (const res of this._sseClients) {
            try {
                res.write(payload);
            } catch {
                this._sseClients.delete(res);
            }
        }
    }

    _scheduleBroadcast() {
        if (this._sseClients.size === 0 || this._broadcastTimer) return;
        this._broadcastTimer = setTimeout(() => {
            this._broadcastTimer = null;
            this._broadcastSnapshot();
        }, SSE_THROTTLE_MS);
    }

    _closeAllSseClients() {
        for (const res of this._sseClients) {
            try { res.end(); } catch { }
        }
        this._sseClients.clear();
    }

    _createApp() {
        const app = express();
        app.disable('x-powered-by');
        app.use(express.json({ limit: '256kb' }));

        app.use((req, res, next) => {
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('X-Frame-Options', 'DENY');
            res.setHeader('Referrer-Policy', 'no-referrer');
            res.setHeader(
                'Content-Security-Policy',
                [
                    "default-src 'self'",
                    "script-src 'self'",
                    "style-src 'self' https://fonts.googleapis.com",
                    "font-src 'self' https://fonts.gstatic.com",
                    "img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net",
                    "connect-src 'self'",
                    "object-src 'none'",
                    "base-uri 'self'",
                    "form-action 'self'",
                    "frame-ancestors 'none'",
                ].join('; '),
            );
            next();
        });

        // Cross-origin / CSRF protection for state-changing API routes
        app.use('/api', (req, res, next) => {
            if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
                return next();
            }

            const fetchSite = req.headers['sec-fetch-site'];
            if (fetchSite === 'cross-site') {
                return res.status(403).json({ error: 'Cross-site requests are forbidden.', code: 'FORBIDDEN' });
            }

            const origin = req.headers.origin;
            if (origin) {
                try {
                    const originHost = new URL(origin).host;
                    if (originHost !== req.headers.host) {
                        return res.status(403).json({ error: 'Cross-origin requests are forbidden.', code: 'FORBIDDEN' });
                    }
                } catch {
                    return res.status(403).json({ error: 'Invalid request origin.', code: 'FORBIDDEN' });
                }
            }

            return next();
        });

        app.use((err, req, res, next) => {
            if (err && err.type === 'entity.parse.failed') {
                return res.status(400).json({ error: 'Invalid JSON request body.', code: 'INVALID_JSON' });
            }
            return next(err);
        });

        app.get('/api/auth/status', (req, res) => {
            const authState = db.getAuthState();
            res.json({
                setupCompleted: authState.setupCompleted,
                passwordEnabled: authState.enabled,
                authenticated: this._auth.isRequestAuthenticated(req),
            });
        });

        app.post('/api/auth/setup', async (req, res) => {
            try {
                const ip = this._auth.getClientIp(req);
                const { setupKey, enablePassword, password } = req.body || {};
                const result = await this._auth.completeSetup(
                    { setupKey, enablePassword: Boolean(enablePassword), password },
                    ip,
                );
                if (result.sessionToken) {
                    this._auth.setSessionCookie(res, result.sessionToken);
                }
                Logger.panel(
                    result.passwordEnabled
                        ? 'Initial panel setup completed with password protection.'
                        : 'Initial panel setup completed without password protection.',
                    'SUCCESS',
                );
                res.json({
                    ok: true,
                    setupCompleted: true,
                    passwordEnabled: result.passwordEnabled,
                    authenticated: true,
                });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/auth/login', async (req, res) => {
            try {
                const ip = this._auth.getClientIp(req);
                const { password } = req.body || {};
                const result = await this._auth.login(password, ip);
                if (result.sessionToken) {
                    this._auth.setSessionCookie(res, result.sessionToken);
                }
                res.json({ ok: true, authenticated: true });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/auth/logout', (req, res) => {
            this._auth.revokeRequestSession(req);
            this._auth.clearSessionCookie(res);
            res.json({ ok: true });
        });

        const protectedMiddleware = (req, res, next) => this._requireAuth(req, res, next);

        app.get('/api/state', protectedMiddleware, (req, res) => {
            res.json(this._buildSnapshot());
        });

        app.get('/api/events', protectedMiddleware, (req, res) => {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache, no-transform');
            res.setHeader('Connection', 'keep-alive');
            res.flushHeaders?.();

            this._sseClients.add(res);
            res.write(`event: snapshot\ndata: ${JSON.stringify(this._buildSnapshot())}\n\n`);

            req.on('close', () => {
                this._sseClients.delete(res);
            });
        });

        app.post('/api/bot/start', protectedMiddleware, async (req, res) => {
            try {
                await this._bot.start();
                res.json({ ok: true, ...this._bot.getStatus() });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/bot/pause', protectedMiddleware, (req, res) => {
            try {
                this._bot.pause();
                res.json({ ok: true, ...this._bot.getStatus() });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/bot/resume', protectedMiddleware, (req, res) => {
            try {
                this._bot.resume();
                res.json({ ok: true, ...this._bot.getStatus() });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/bot/stop', protectedMiddleware, async (req, res) => {
            try {
                await this._bot.stop();
                res.json({ ok: true, ...this._bot.getStatus() });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.get('/api/tokens', protectedMiddleware, (req, res) => {
            res.json({ accounts: this._buildSnapshot().accounts });
        });

        app.post('/api/tokens', protectedMiddleware, async (req, res) => {
            try {
                const { token } = req.body || {};
                const created = await this._bot.addToken(token);
                const snapshot = this._buildSnapshot();
                const account = snapshot.accounts.find(a => a.id === created.id);
                res.status(201).json({ ok: true, account });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/tokens/bulk', protectedMiddleware, async (req, res) => {
            try {
                const { rawText, tokens } = req.body || {};
                let entries;

                if (typeof rawText === 'string') {
                    entries = db.parseBulkTokensText(rawText);
                } else if (Array.isArray(tokens)) {
                    entries = tokens.map((item, idx) => ({
                        line: idx + 1,
                        raw: typeof item === 'string' ? item : '',
                    }));
                } else {
                    return res.status(400).json({
                        error: 'Provide multi-line token text or a tokens array.',
                        code: 'INVALID_TOKEN',
                    });
                }

                if (entries.length === 0) {
                    return res.status(400).json({
                        error: 'No tokens found in the submitted input.',
                        code: 'INVALID_TOKEN',
                    });
                }

                if (entries.length > MAX_BULK_TOKENS) {
                    return res.status(400).json({
                        error: `Maximum ${MAX_BULK_TOKENS} tokens allowed per bulk import.`,
                        code: 'TOO_MANY_TOKENS',
                    });
                }

                const result = await this._bot.addTokensBulk(entries);

                const snapshot = this._buildSnapshot();
                const addedIdSet = new Set(result.accounts.map(a => a.id));
                const sanitizedAdded = snapshot.accounts.filter(a => addedIdSet.has(a.id));

                res.status(result.addedCount > 0 ? 201 : 200).json({
                    ok: true,
                    totalProcessed: result.totalProcessed,
                    addedCount: result.addedCount,
                    duplicateCount: result.duplicateCount,
                    invalidCount: result.invalidCount,
                    invalid: result.invalid.slice(0, 20),
                    accounts: sanitizedAdded,
                });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.put('/api/tokens/:id', protectedMiddleware, async (req, res) => {
            try {
                const { token } = req.body || {};
                const id = parsePositiveId(req.params.id);
                if (!id) {
                    return res.status(400).json({ error: 'Invalid token ID.', code: 'INVALID_TOKEN' });
                }
                await this._bot.replaceToken(id, token);
                const snapshot = this._buildSnapshot();
                const account = snapshot.accounts.find(a => a.id === id);
                res.json({ ok: true, account });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.delete('/api/tokens/:id', protectedMiddleware, (req, res) => {
            try {
                const id = parsePositiveId(req.params.id);
                if (!id) {
                    return res.status(400).json({ error: 'Invalid token ID.', code: 'INVALID_TOKEN' });
                }
                this._bot.removeToken(id);
                res.json({ ok: true });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.put('/api/config', protectedMiddleware, async (req, res) => {
            try {
                const { interval, channels } = req.body || {};
                const config = await this._bot.updateConfig({ interval, channels });
                res.json({ ok: true, config });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.post('/api/channels', protectedMiddleware, async (req, res) => {
            try {
                const rawChannelId = req.body?.channelId;
                const channelId = typeof rawChannelId === 'string' ? rawChannelId.trim() : '';
                if (!/^\d{1,30}$/.test(channelId)) {
                    return res.status(400).json({
                        error: 'Channel ID must be a valid numeric Discord ID.',
                        code: 'INVALID_CHANNEL',
                    });
                }
                const current = db.getChannelIds();
                if (current.includes(channelId)) {
                    return res.status(409).json({
                        error: 'Channel ID already exists.',
                        code: 'DUPLICATE_CHANNEL',
                    });
                }
                const config = await this._bot.updateConfig({ channels: [...current, channelId] });
                res.status(201).json({ ok: true, config });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.delete('/api/channels/:channelId', protectedMiddleware, async (req, res) => {
            try {
                const target = String(req.params.channelId || '').trim();
                const current = db.getChannelIds();
                if (!current.includes(target)) {
                    return res.status(404).json({ error: 'Channel not found.', code: 'NOT_FOUND' });
                }
                const next = current.filter(ch => ch !== target);
                const config = await this._bot.updateConfig({ channels: next });
                res.json({ ok: true, config });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.get('/api/settings/panel', protectedMiddleware, (req, res) => {
            const authState = db.getAuthState();
            const config = db.getConfig();
            res.json(this._getPanelSettings(config.port, authState.enabled));
        });

        app.put('/api/settings/port', protectedMiddleware, (req, res) => {
            try {
                const updatedPort = db.updatePort(req.body?.port);
                const restartRequired = updatedPort !== this._port;
                Logger.panel(
                    `Panel port updated to ${updatedPort}.${restartRequired ? ' Restart required to apply new port.' : ''}`,
                    'INFO',
                );
                this._scheduleBroadcast();
                res.json({
                    ok: true,
                    port: updatedPort,
                    effectivePort: this._port,
                    portRestartRequired: restartRequired,
                });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        app.put('/api/settings/password', protectedMiddleware, async (req, res) => {
            try {
                const ip = this._auth.getClientIp(req);
                const { currentPassword, newPassword, disable } = req.body || {};
                const result = await this._auth.updatePasswordSettings(
                    {
                        currentPassword,
                        newPassword,
                        disable: Boolean(disable),
                    },
                    ip,
                );

                this._closeAllSseClients();

                if (result.sessionToken) {
                    this._auth.setSessionCookie(res, result.sessionToken);
                } else {
                    this._auth.clearSessionCookie(res);
                }

                Logger.panel(
                    result.passwordEnabled
                        ? 'Panel password updated.'
                        : 'Panel password protection disabled.',
                    'INFO',
                );
                res.json({
                    ok: true,
                    passwordEnabled: result.passwordEnabled,
                });
            } catch (err) {
                this._sendError(res, err);
            }
        });

        if (fs.existsSync(this._publicDir)) {
            app.use(express.static(this._publicDir));
        }

        app.get('/', (req, res) => {
            const indexHtml = path.join(this._publicDir, 'index.html');
            if (fs.existsSync(indexHtml)) {
                return res.sendFile(indexHtml);
            }
            return res.status(200).json({
                service: 'discord-level-grinder',
                status: 'api-ready',
                message: 'Web panel UI files not found.',
            });
        });

        app.use('/api', (req, res) => {
            res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
        });

        return app;
    }

    async start({ host, port } = {}) {
        if (this._server) return { host: this._host, port: this._port };

        const config = db.getConfig();
        const envPort = process.env.PORT ? Number(process.env.PORT) : null;
        this._port = Number.isInteger(port)
            ? port
            : (envPort && Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535 ? envPort : config.port);
        this._host = host || process.env.HOST || '0.0.0.0';

        this._app = this._createApp();
        this._server = http.createServer(this._app);

        await new Promise((resolve, reject) => {
            const onError = (err) => {
                this._server = null;
                reject(err);
            };
            this._server.once('error', onError);
            this._server.listen(this._port, this._host, () => {
                this._server.removeListener('error', onError);
                const addr = this._server.address();
                if (addr && typeof addr === 'object') {
                    this._port = addr.port;
                }
                resolve();
            });
        });

        this._stateHandler = () => this._scheduleBroadcast();
        state.on('change', this._stateHandler);

        this._tickTimer = setInterval(() => {
            if (this._sseClients.size > 0 && this._bot.getStatus().engineStatus === 'running') {
                this._broadcastSnapshot();
            }
        }, SSE_TICK_MS);
        if (this._tickTimer.unref) {
            this._tickTimer.unref();
        }

        return { host: this._host, port: this._port };
    }

    async stop() {
        if (this._stateHandler) {
            state.removeListener('change', this._stateHandler);
            this._stateHandler = null;
        }
        if (this._broadcastTimer) {
            clearTimeout(this._broadcastTimer);
            this._broadcastTimer = null;
        }
        if (this._tickTimer) {
            clearInterval(this._tickTimer);
            this._tickTimer = null;
        }

        this._closeAllSseClients();

        if (this._server) {
            const server = this._server;
            this._server = null;
            await new Promise((resolve) => {
                server.close(() => resolve());
                if (typeof server.closeAllConnections === 'function') {
                    server.closeAllConnections();
                }
            });
        }
    }
}

module.exports = new WebServer();
module.exports.WebServer = WebServer;
module.exports.maskToken = maskToken;
