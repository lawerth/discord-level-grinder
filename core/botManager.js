'use strict';

const https = require('https');
const { EventEmitter } = require('events');
const { Client, Options } = require('discord.js-selfbot-v13');
const discordWs = require('discord.js-selfbot-v13/src/WebSocket');

const db = require('./db');
const state = require('./state');
const Logger = require('./logger');
const networkMonitor = require('./network');
const generateSentence = require('./sentenceGenerator');

const CHROME_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const CHROME_CIPHERS = [
    'TLS_AES_128_GCM_SHA256',
    'TLS_AES_256_GCM_SHA384',
    'TLS_CHACHA20_POLY1305_SHA256',
    'ECDHE-ECDSA-AES128-GCM-SHA256',
    'ECDHE-RSA-AES128-GCM-SHA256',
    'ECDHE-ECDSA-AES256-GCM-SHA384',
    'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-ECDSA-CHACHA20-POLY1305',
    'ECDHE-RSA-CHACHA20-POLY1305',
    'ECDHE-RSA-AES128-SHA',
    'ECDHE-RSA-AES256-SHA',
    'AES128-GCM-SHA256',
    'AES256-GCM-SHA384',
    'AES128-SHA',
    'AES256-SHA',
].join(':');

const wsAgent = new https.Agent({
    ciphers: CHROME_CIPHERS,
    honorCipherOrder: true,
    minVersion: 'TLSv1.2',
});

if (!discordWs.__patchedByGrinder) {
    const _originalCreate = discordWs.create;
    discordWs.create = (gateway, query = {}, ...args) => {
        const wsOptions = args[0] || {};
        wsOptions.headers = {
            'User-Agent': CHROME_USER_AGENT,
            'Origin': 'https://discord.com',
            'Accept-Language': 'en-US,en;q=0.9',
            'Cache-Control': 'no-cache',
            'Pragma': 'no-cache',
            ...(wsOptions.headers || {}),
        };
        if (!wsOptions.agent) {
            wsOptions.agent = wsAgent;
        }
        args[0] = wsOptions;
        return _originalCreate(gateway, query, ...args);
    };
    discordWs.__patchedByGrinder = true;
}

const CACHE_SWEEP_INTERVAL = 5 * 60 * 1000;
const STATUS_REFRESH_INTERVAL = 30 * 60 * 1000;
const WORKING_TIME_FLUSH_INTERVAL = 10 * 1000;

class RateLimitedQueue {
    constructor(delay = 1500, maxSize = 1000) {
        this.queue = [];
        this.running = false;
        this.delay = delay;
        this.maxSize = maxSize;
    }

    enqueue(fn) {
        if (this.queue.length >= this.maxSize) {
            Logger.warning('Queue max size reached, dropping task to prevent memory leak.');
            return;
        }
        this.queue.push(fn);
        this.run();
    }

    clear() {
        this.queue.length = 0;
    }

    async run() {
        if (this.running) return;
        this.running = true;

        while (this.queue.length > 0) {
            const fn = this.queue.shift();
            try {
                await fn();
            } catch (err) {
                Logger.error(`Queue task error: ${err.message}`);
            }
            await new Promise(r => setTimeout(r, this.delay));
        }
        this.running = false;
    }
}

function createCodedError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

class BotManager extends EventEmitter {
    constructor({ ClientClass = Client } = {}) {
        super();
        this._ClientClass = ClientClass;
        this._controllers = new Map();
        this._channels = [];
        this._intervalMs = 60 * 1000;
        this._engineStatus = 'stopped';
        this._isPaused = false;
        this._workingFlushTimer = null;
        this._initialized = false;
        this._networkHandlersBound = false;
        this._liveConnectQueue = Promise.resolve();
    }

    _isEngineActive() {
        return (
            this._engineStatus === 'running' ||
            this._engineStatus === 'paused' ||
            this._engineStatus === 'starting'
        );
    }

    init() {
        if (this._initialized) return;
        this._initialized = true;

        const tokens = db.getTokens();
        for (const t of tokens) {
            if (t.status === 'active' || t.status === 'pending') {
                db.updateTokenRuntime(t.id, { status: 'idle' });
            }
        }

        const config = db.getConfig();
        this._channels = [...config.channels];
        this._intervalMs = config.interval * 1000;

        const freshTokens = db.getTokens();
        const stats = db.getStats();
        state.hydrate(stats, freshTokens, this._channels.length);
        state.set('engineStatus', 'stopped');
        state.set('isPaused', false);

        if (!this._networkHandlersBound) {
            this._networkHandlersBound = true;
            networkMonitor.on('online', () => state.emit('change', 'networkOnline', true));
            networkMonitor.on('offline', () => state.emit('change', 'networkOnline', false));
        }
        networkMonitor.start();
    }

    getStatus() {
        return {
            engineStatus: this._engineStatus,
            isPaused: this._isPaused,
        };
    }

    getSnapshot() {
        return {
            ...state.snapshot({ networkOnline: networkMonitor.online }),
            config: db.getConfig(),
            accounts: state.getAccounts(),
        };
    }

    async start() {
        if (this._engineStatus !== 'stopped') {
            throw createCodedError('INVALID_STATE', `Cannot start while engine is ${this._engineStatus}.`);
        }

        const config = db.getConfig();
        this._channels = [...config.channels];
        this._intervalMs = config.interval * 1000;
        state.set('activeChannels', this._channels.length);

        if (this._channels.length === 0) {
            throw createCodedError('NO_CHANNELS', 'Please add at least one channel ID before starting.');
        }

        const tokens = db.getTokens();
        if (tokens.length === 0) {
            throw createCodedError('NO_TOKENS', 'Please add at least one token before starting.');
        }

        const runnableTokens = tokens.filter(t => t.status !== 'invalid');
        if (runnableTokens.length === 0) {
            throw createCodedError('NO_VALID_TOKENS', 'All configured tokens are marked invalid. Replace or update a token first.');
        }

        this._setEngineStatus('starting', false);
        Logger.info(`Starting login for ${runnableTokens.length} accounts...`);

        let successCount = 0;
        for (const tokenRecord of runnableTokens) {
            if (this._engineStatus !== 'starting') break;
            if (!db.getTokenById(tokenRecord.id)) continue;
            if (this._controllers.has(tokenRecord.id)) continue;
            const success = await this._startAccount(tokenRecord);
            if (success) successCount++;
        }

        if (this._engineStatus !== 'starting') {
            return;
        }

        if (successCount === 0 && this._controllers.size === 0) {
            await this.stop();
            throw createCodedError('NO_VALID_TOKENS', 'Failed to log in any accounts. Check account status details.');
        }

        Logger.info(`${successCount}/${runnableTokens.length} accounts successfully logged in.`);
        this._setEngineStatus('running', false);
        state.startWorkingSegment();
        this._startWorkingTimeFlush();
    }

    pause() {
        if (this._engineStatus !== 'running') {
            throw createCodedError('INVALID_STATE', 'Bot is not currently running.');
        }

        this._flushWorkingTime(false);
        this._setEngineStatus('paused', true);

        for (const controller of this._controllers.values()) {
            controller.clearTimers();
        }
        Logger.info('Automated messaging paused.');
    }

    resume() {
        if (this._engineStatus !== 'paused') {
            throw createCodedError('INVALID_STATE', 'Bot is not currently paused.');
        }

        this._setEngineStatus('running', false);
        state.startWorkingSegment();

        for (const controller of this._controllers.values()) {
            controller.startTimers();
        }
        Logger.info('Automated messaging resumed.');
    }

    async stop() {
        if (this._engineStatus === 'stopped' || this._engineStatus === 'stopping') {
            return;
        }

        this._setEngineStatus('stopping', false);
        this._stopWorkingTimeFlush();
        this._flushWorkingTime(false);

        const controllers = Array.from(this._controllers.values());
        this._controllers.clear();

        for (const controller of controllers) {
            controller.dispose();
        }

        for (const token of db.getTokens()) {
            if (token.status !== 'invalid') {
                db.updateTokenRuntime(token.id, { status: 'idle' });
                state.setAccount(token.id, { status: 'idle' });
            }
        }

        db.flush();
        this._setEngineStatus('stopped', false);
        Logger.info('All accounts disconnected and engine stopped.');
    }

    async updateConfig({ interval, channels }) {
        const isActive = this._isEngineActive();

        if (channels !== undefined) {
            if (!Array.isArray(channels)) {
                throw createCodedError('INVALID_CHANNEL', 'Channels must be an array.');
            }
            const nonEmpty = channels.map(c => (typeof c === 'string' ? c.trim() : '')).filter(Boolean);
            if (isActive && nonEmpty.length === 0) {
                throw createCodedError('NO_CHANNELS', 'At least one channel is required while the bot is running.');
            }
        }

        let intervalChanged = false;
        let addedChannels = [];
        let channelsChanged = false;

        if (interval !== undefined) {
            const updatedInterval = db.updateInterval(interval);
            const nextMs = updatedInterval * 1000;
            if (nextMs !== this._intervalMs) {
                this._intervalMs = nextMs;
                intervalChanged = true;
            }
        }

        if (channels !== undefined) {
            const oldSet = new Set(this._channels);
            const savedChannels = db.setChannels(channels);
            addedChannels = savedChannels.filter(ch => !oldSet.has(ch));
            channelsChanged =
                savedChannels.length !== this._channels.length ||
                savedChannels.some((ch, idx) => ch !== this._channels[idx]);
            this._channels = savedChannels;
            state.set('activeChannels', savedChannels.length);
        }

        if (isActive) {
            for (const controller of this._controllers.values()) {
                if (channelsChanged) {
                    if (addedChannels.length > 0) {
                        await controller.prefetchChannels(addedChannels);
                    }
                    controller.performCacheSweep();
                }
                if (intervalChanged && this._engineStatus === 'running') {
                    controller.startTimers();
                }
            }
        }

        return db.getConfig();
    }

    _enqueueLiveConnect(records) {
        const list = Array.isArray(records) ? records : [records];
        if (list.length === 0) return;

        this._liveConnectQueue = this._liveConnectQueue
            .then(async () => {
                for (const record of list) {
                    if (!this._isEngineActive()) break;
                    const fresh = db.getTokenById(record.id);
                    if (!fresh || fresh.status === 'invalid') continue;
                    if (this._controllers.has(record.id)) continue;

                    await this._startAccount(fresh).catch(err => {
                        Logger.error(`Failed to start token #${record.id}: ${err.message}`, record.id);
                    });
                }
            })
            .catch(() => { });
    }

    async addToken(rawToken) {
        const record = db.addToken(rawToken);
        state.setAccount(record.id, record);

        if (this._isEngineActive()) {
            this._enqueueLiveConnect([record]);
        }

        return state.getAccounts().find(a => a.id === record.id) || record;
    }

    async addTokensBulk(entries) {
        const result = db.addTokensBulk(entries);

        if (result.added.length > 0) {
            state.setAccountsBatch(result.added);

            if (this._isEngineActive()) {
                this._enqueueLiveConnect(result.added);
            }
        }

        const accountMap = new Map(state.getAccounts().map(a => [a.id, a]));
        return {
            totalProcessed: result.totalProcessed,
            addedCount: result.added.length,
            duplicateCount: result.duplicateCount,
            invalidCount: result.invalid.length,
            invalid: result.invalid,
            accounts: result.added.map(rec => accountMap.get(rec.id) || rec),
        };
    }

    async replaceToken(id, newRawToken) {
        const numId = Number(id);
        const existing = db.getTokenById(numId);
        if (!existing) {
            throw createCodedError('NOT_FOUND', 'Token not found.');
        }

        const wasInvalid = existing.status === 'invalid';
        const existingController = this._controllers.get(numId);
        if (existingController) {
            existingController.dispose();
            this._controllers.delete(numId);
        }

        const updated = db.updateToken(numId, newRawToken);
        if (wasInvalid) {
            db.incrementStat('replacedTokens', 1);
            state.increment('replacedTokens', 1);
        }
        state.setAccount(numId, {
            username: updated.username,
            avatarUrl: updated.avatarUrl,
            status: 'idle',
            lastError: null,
        });

        if (this._isEngineActive()) {
            this._enqueueLiveConnect([updated]);
        }

        return state.getAccounts().find(a => a.id === numId) || updated;
    }

    removeToken(id) {
        const numId = Number(id);
        const existing = db.getTokenById(numId);
        if (!existing) {
            throw createCodedError('NOT_FOUND', 'Token not found.');
        }

        const controller = this._controllers.get(numId);
        if (controller) {
            controller.dispose();
            this._controllers.delete(numId);
        }

        db.removeToken(numId);
        state.removeAccount(numId);
        return true;
    }

    async shutdown() {
        await this.stop();
        networkMonitor.stop();
        db.flush();
    }

    _setEngineStatus(status, isPaused) {
        this._engineStatus = status;
        this._isPaused = isPaused;
        state.set('engineStatus', status);
        state.set('isPaused', isPaused);
    }

    _startWorkingTimeFlush() {
        this._stopWorkingTimeFlush();
        this._workingFlushTimer = setInterval(() => {
            if (this._engineStatus === 'running') {
                this._flushWorkingTime(true);
            }
        }, WORKING_TIME_FLUSH_INTERVAL);
        if (this._workingFlushTimer.unref) {
            this._workingFlushTimer.unref();
        }
    }

    _stopWorkingTimeFlush() {
        if (this._workingFlushTimer) {
            clearInterval(this._workingFlushTimer);
            this._workingFlushTimer = null;
        }
    }

    _flushWorkingTime(keepRunning) {
        const delta = state.commitWorkingSegment(keepRunning);
        if (delta > 0) {
            db.addWorkingSeconds(delta);
        }
    }

    async _startAccount(tokenRecord) {
        const tokenId = tokenRecord.id;
        const ClientClass = this._ClientClass;

        const client = new ClientClass({
            sweepInterval: 300,
            ws: {
                capabilities: 30717,
                agent: wsAgent,
            },
            makeCache: Options.cacheWithLimits({
                MessageManager: 0,
                GuildMemberManager: 0,
                ThreadManager: 0,
                ThreadMemberManager: 0,
                ReactionManager: 0,
                ReactionUserManager: 0,
                GuildStickerManager: 0,
                GuildEmojiManager: 0,
                GuildInviteManager: 0,
                GuildScheduledEventManager: 0,
                PresenceManager: 0,
                StageInstanceManager: 0,
                VoiceStateManager: 0,
                UserManager: {
                    maxSize: 1,
                    keepOverLimit: (user) => user.id === client.user?.id,
                },
            }),
        });

        const sendQueue = new RateLimitedQueue(1500);
        const timers = {
            randomMessageTimeout: null,
            randomMessageInterval: null,
            cacheSweepInterval: null,
            statusRefreshInterval: null,
        };

        let disposed = false;
        let isInvalidated = false;
        let wasActive = false;
        let accountUsername = tokenRecord.username || null;

        db.updateTokenRuntime(tokenId, { status: 'pending', lastError: null });
        state.setAccount(tokenId, { status: 'pending', lastError: null });

        const clearTimers = () => {
            if (timers.randomMessageTimeout) {
                clearTimeout(timers.randomMessageTimeout);
                timers.randomMessageTimeout = null;
            }
            if (timers.randomMessageInterval) {
                clearInterval(timers.randomMessageInterval);
                timers.randomMessageInterval = null;
            }
            sendQueue.clear();
        };

        const performCacheSweep = () => {
            if (disposed || !client.channels || !client.guilds) return;
            const channelSet = new Set(this._channels);

            const targetGuildIds = new Set();
            channelSet.forEach(chId => {
                const ch = client.channels.cache.get(chId);
                if (ch && ch.guildId) {
                    targetGuildIds.add(ch.guildId);
                }
            });

            client.channels.cache.sweep(ch => !channelSet.has(ch.id));
            client.guilds.cache.sweep(g => !targetGuildIds.has(g.id));

            client.guilds.cache.forEach(guild => {
                if (guild.channels && guild.channels.cache) {
                    guild.channels.cache.sweep(ch => !channelSet.has(ch.id));
                }
                if (guild.members && guild.members.cache) {
                    guild.members.cache.sweep(m => m.id !== client.user?.id);
                }
                if (guild.presences && guild.presences.cache) guild.presences.cache.clear();
                if (guild.roles && guild.roles.cache) guild.roles.cache.clear();
                if (guild.emojis && guild.emojis.cache) guild.emojis.cache.clear();
                if (guild.stickers && guild.stickers.cache) guild.stickers.cache.clear();
            });

            if (client.users && client.users.cache) {
                client.users.cache.sweep(u => u.id !== client.user?.id);
            }
        };

        const dispose = () => {
            if (disposed) return;
            disposed = true;
            clearTimers();
            if (timers.cacheSweepInterval) {
                clearInterval(timers.cacheSweepInterval);
                timers.cacheSweepInterval = null;
            }
            if (timers.statusRefreshInterval) {
                clearInterval(timers.statusRefreshInterval);
                timers.statusRefreshInterval = null;
            }
            try {
                client.destroy();
            } catch { }
        };

        const handleTokenInvalidation = (reason, isInitial = false) => {
            if (isInvalidated || disposed) return;
            isInvalidated = true;

            const invalidName = accountUsername || 'Unknown';
            db.updateTokenRuntime(tokenId, {
                username: invalidName,
                status: 'invalid',
                lastError: reason || 'Invalid token',
            });
            state.setAccount(tokenId, {
                username: invalidName,
                status: 'invalid',
                lastError: reason || 'Invalid token',
            });

            if (isInitial || !wasActive) {
                Logger.error(`Token login failed: ${reason}`, tokenId);
            } else {
                Logger.error(`Token became invalid during runtime: ${reason}`, tokenId);
            }

            if (this._controllers.get(tokenId)?.client === client) {
                this._controllers.delete(tokenId);
            }
            dispose();
        };

        const sendRandomMessage = () => {
            if (disposed || isInvalidated || this._isPaused) return;
            const currentChannels = this._channels;
            if (!currentChannels || currentChannels.length === 0) return;

            const randomSentence = generateSentence();
            const randomChannelId = currentChannels[Math.floor(Math.random() * currentChannels.length)];

            sendQueue.enqueue(async () => {
                if (disposed || isInvalidated || this._isPaused) return;
                if (!networkMonitor.online) return;

                let channel = client.channels.cache.get(randomChannelId);
                if (!channel) {
                    try {
                        channel = await client.channels.fetch(randomChannelId);
                    } catch {
                        channel = null;
                    }
                }
                if (!channel) {
                    Logger.error(`Channel not found: ${randomChannelId}`, tokenId);
                    return;
                }

                try {
                    await channel.send(randomSentence);
                    const now = Date.now();
                    db.incrementTokenMessageCount(tokenId, randomChannelId, now);
                    const currentAccount = state.getAccounts().find(a => a.id === tokenId);
                    state.setAccount(tokenId, {
                        messageCount: (currentAccount ? currentAccount.messageCount : 0) + 1,
                        lastChannelId: randomChannelId,
                        lastMessageTime: now,
                    });
                    state.increment('messagesSent', 1);
                } catch (err) {
                    if (networkMonitor.handleError(err)) return;
                    if (err.httpStatus === 429 || (err.message && err.message.includes('rate limit'))) {
                        db.incrementStat('rateLimits', 1);
                        state.increment('rateLimits', 1);
                        const retryAfter = err.retryAfter || 'unknown';
                        Logger.warning(`Rate limited for ${retryAfter}s`, tokenId);
                    } else if (
                        err.httpStatus === 401 ||
                        (err.message && (
                            err.message.includes('401') ||
                            err.message.toLowerCase().includes('unauthorized') ||
                            err.message.toLowerCase().includes('token')
                        ))
                    ) {
                        handleTokenInvalidation(err.message);
                    } else {
                        Logger.error(`Message send error: ${err.message}`, tokenId);
                    }
                }
            });
        };

        const startTimers = () => {
            if (disposed || isInvalidated || this._isPaused) return;
            if (!wasActive) return;

            clearTimers();

            const initialDelay = Math.floor(Math.random() * this._intervalMs);

            timers.randomMessageTimeout = setTimeout(() => {
                if (disposed || isInvalidated || this._isPaused) return;
                sendRandomMessage();

                timers.randomMessageInterval = setInterval(() => {
                    if (disposed || isInvalidated || this._isPaused) return;
                    sendRandomMessage();
                }, this._intervalMs);
            }, initialDelay);
        };

        const prefetchChannels = async (channelList) => {
            if (disposed || isInvalidated) return;
            for (const chId of channelList) {
                if (disposed || isInvalidated) return;
                try {
                    await client.channels.fetch(chId);
                } catch (err) {
                    Logger.error(`Failed to pre-fetch channel ${chId}: ${err.message}`, tokenId);
                }
            }
        };

        const controller = {
            tokenId,
            client,
            startTimers,
            clearTimers,
            performCacheSweep,
            prefetchChannels,
            dispose,
        };
        this._controllers.set(tokenId, controller);

        timers.cacheSweepInterval = setInterval(() => {
            performCacheSweep();
        }, CACHE_SWEEP_INTERVAL);

        client.on('error', (err) => {
            if (disposed || isInvalidated) return;
            if (!networkMonitor.handleError(err)) {
                Logger.error(`Client error: ${err?.message || err}`, tokenId);
            }
        });

        client.on('shardError', (err) => {
            if (disposed || isInvalidated) return;
            if (!networkMonitor.handleError(err)) {
                Logger.warning(`Shard error: ${err?.message || err}`, tokenId);
            }
        });

        client.on('shardDisconnect', (event) => {
            if (event && event.code === 4004) {
                handleTokenInvalidation('Invalid token');
            }
        });

        client.on('ready', async () => {
            if (disposed || isInvalidated) return;

            wasActive = true;
            accountUsername = client.user.username;
            Logger.success(`Logged in as ${client.user.username}`, tokenId);

            // Fetch user settings from API to preserve custom status across reconnects
            let savedCustomStatus = null;
            try {
                await client.settings.fetch();
                savedCustomStatus = client.settings.customStatus || null;
                if (client.options?.ws) {
                    delete client.options.ws.presence;
                }
            } catch (err) {
                Logger.warning(`Could not fetch settings for ${client.user.username}: ${err.message}`, tokenId);
            }

            if (disposed || isInvalidated) return;

            if (savedCustomStatus) {
                timers.statusRefreshInterval = setInterval(async () => {
                    if (disposed || isInvalidated || !client.user) return;
                    try {
                        await client.settings.fetch();
                    } catch { }
                }, STATUS_REFRESH_INTERVAL);
            }

            const avatarUrl = typeof client.user.displayAvatarURL === 'function'
                ? client.user.displayAvatarURL({ format: 'png', size: 128, dynamic: true })
                : null;

            db.updateTokenRuntime(tokenId, {
                username: client.user.username,
                avatarUrl,
                status: 'active',
                lastError: null,
            });
            state.setAccount(tokenId, {
                username: client.user.username,
                avatarUrl,
                status: 'active',
                lastError: null,
            });

            await prefetchChannels([...this._channels]);
            if (disposed || isInvalidated) return;

            performCacheSweep();
            startTimers();
        });

        try {
            await client.login(tokenRecord.token.trim());
            return !disposed && !isInvalidated;
        } catch (err) {
            handleTokenInvalidation(err.message, true);
            return false;
        }
    }
}

module.exports = new BotManager();
module.exports.BotManager = BotManager;
module.exports.RateLimitedQueue = RateLimitedQueue;
