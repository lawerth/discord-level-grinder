'use strict';

const { EventEmitter } = require('events');

class State extends EventEmitter {
    constructor() {
        super();
        this.setMaxListeners(50);

        this._data = {
            engineStatus: 'stopped', // 'stopped' | 'starting' | 'running' | 'paused' | 'stopping'
            isPaused: false,
            activeAccounts: 0,
            totalAccounts: 0,
            invalidTokens: 0,
            replacedTokens: 0,
            messagesSent: 0,
            rateLimits: 0,
            activeChannels: 0,
            baseWorkingSeconds: 0,
            runSegmentStart: null,
        };

        this._accountMap = new Map();
    }

    get(field) {
        return this._data[field];
    }

    set(field, value) {
        const old = this._data[field];
        if (old === value) return;
        this._data[field] = value;
        this.emit('change', field, value);
    }

    increment(field, delta = 1) {
        if (typeof this._data[field] !== 'number') return;
        this._data[field] += delta;
        this.emit('change', field, this._data[field]);
    }

    decrement(field, delta = 1) {
        if (typeof this._data[field] !== 'number') return;
        this._data[field] = Math.max(0, this._data[field] - delta);
        this.emit('change', field, this._data[field]);
    }

    hydrate(stats, tokens, channelCount) {
        this._data.messagesSent = stats.messagesSent || 0;
        this._data.rateLimits = stats.rateLimits || 0;
        this._data.replacedTokens = stats.replacedTokens || 0;
        this._data.baseWorkingSeconds = stats.workingSeconds || 0;
        this._data.activeChannels = channelCount || 0;

        this._accountMap.clear();
        for (const t of tokens) {
            this._upsertAccount(t.id, t);
        }

        this._recalculateAccountCounts();
        this.emit('change', '_hydrate', null);
    }

    // Raw tokens are intentionally omitted from runtime state.
    _upsertAccount(id, info) {
        const existing = this._accountMap.get(id) || {
            id,
            username: null,
            avatarUrl: null,
            status: 'idle',
            lastError: null,
            messageCount: 0,
            lastChannelId: null,
            lastMessageTime: null,
        };

        const next = { ...existing, id };
        if (info.username !== undefined) next.username = info.username;
        if (info.avatarUrl !== undefined) next.avatarUrl = info.avatarUrl;
        if (info.status !== undefined) next.status = info.status;
        if (info.lastError !== undefined) next.lastError = info.lastError;
        if (info.messageCount !== undefined) next.messageCount = info.messageCount;
        if (info.lastChannelId !== undefined) next.lastChannelId = info.lastChannelId;
        if (info.lastMessageTime !== undefined) next.lastMessageTime = info.lastMessageTime;

        this._accountMap.set(id, next);
    }

    setAccount(id, info) {
        this._upsertAccount(id, info);
        this._recalculateAccountCounts();
        this.emit('change', 'accountMap', id);
    }

    setAccountsBatch(records) {
        if (!Array.isArray(records) || records.length === 0) return;

        for (const info of records) {
            if (!info || info.id === undefined) continue;
            this._upsertAccount(info.id, info);
        }

        this._recalculateAccountCounts();
        this.emit('change', 'accountMap', null);
    }

    removeAccount(id) {
        if (!this._accountMap.has(id)) return;
        this._accountMap.delete(id);
        this._recalculateAccountCounts();
        this.emit('change', 'accountMap', id);
    }

    _recalculateAccountCounts() {
        let active = 0;
        let invalid = 0;

        for (const info of this._accountMap.values()) {
            if (info.status === 'active') active++;
            else if (info.status === 'invalid') invalid++;
        }

        this._data.totalAccounts = this._accountMap.size;
        this._data.activeAccounts = active;
        this._data.invalidTokens = invalid;
    }

    getAccounts() {
        return Array.from(this._accountMap.values()).sort((a, b) => a.id - b.id);
    }

    getInvalidAccounts() {
        return this.getAccounts()
            .filter(a => a.status === 'invalid')
            .map(a => ({ id: a.id, username: a.username || 'Unknown', lastError: a.lastError }));
    }

    startWorkingSegment() {
        if (this._data.runSegmentStart === null) {
            this._data.runSegmentStart = Date.now();
        }
    }

    commitWorkingSegment(keepRunning = false) {
        if (this._data.runSegmentStart === null) return 0;
        const now = Date.now();
        const elapsedSec = Math.floor((now - this._data.runSegmentStart) / 1000);
        if (elapsedSec > 0) {
            this._data.baseWorkingSeconds += elapsedSec;
        }
        if (keepRunning) {
            this._data.runSegmentStart += elapsedSec * 1000;
        } else {
            this._data.runSegmentStart = null;
        }
        return elapsedSec;
    }

    getWorkingSeconds() {
        let extra = 0;
        if (this._data.runSegmentStart !== null) {
            extra = Math.floor((Date.now() - this._data.runSegmentStart) / 1000);
        }
        return this._data.baseWorkingSeconds + Math.max(0, extra);
    }

    getMemoryMB() {
        return Math.round(process.memoryUsage().rss / 1024 / 1024);
    }

    snapshot({ networkOnline = true } = {}) {
        return {
            engineStatus: this._data.engineStatus,
            isPaused: this._data.isPaused,
            activeAccounts: this._data.activeAccounts,
            totalAccounts: this._data.totalAccounts,
            invalidTokens: this._data.invalidTokens,
            replacedTokens: this._data.replacedTokens,
            messagesSent: this._data.messagesSent,
            rateLimits: this._data.rateLimits,
            activeChannels: this._data.activeChannels,
            workingSeconds: this.getWorkingSeconds(),
            memoryMB: this.getMemoryMB(),
            networkOnline,
            invalidAccounts: this.getInvalidAccounts(),
        };
    }
}

module.exports = new State();
