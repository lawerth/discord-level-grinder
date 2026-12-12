'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DEFAULT_DB_PATH = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.join(__dirname, '..', 'data', 'grinder.db');

const DEFAULT_SETTINGS = {
    interval: '60',
    port: '3000',
    auth_enabled: '0',
    auth_password_hash: '',
    auth_setup_completed: '0',
    stat_messages_sent: '0',
    stat_rate_limits: '0',
    stat_replaced_tokens: '0',
    stat_working_seconds: '0',
};

const STAT_KEYS = {
    messagesSent: 'stat_messages_sent',
    rateLimits: 'stat_rate_limits',
    replacedTokens: 'stat_replaced_tokens',
    workingSeconds: 'stat_working_seconds',
};

const DISCORD_TOKEN_EXACT_RE = /^(?:mfa\.[A-Za-z0-9_-]{20,}|[A-Za-z0-9_=-]{20,32}\.[A-Za-z0-9_-]{5,10}\.[A-Za-z0-9_-]{24,})$/;
const MAX_TOKEN_LENGTH = 512;

function createDbError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

function normalizeToken(rawToken) {
    if (typeof rawToken !== 'string') return '';
    let token = rawToken.trim();
    if (
        (token.startsWith('"') && token.endsWith('"')) ||
        (token.startsWith("'") && token.endsWith("'"))
    ) {
        token = token.slice(1, -1).trim();
    }
    return token;
}

// Extract Discord token from standalone or combo lines; discard email/password.
function extractDiscordToken(rawInput) {
    if (typeof rawInput !== 'string') return null;
    const trimmed = normalizeToken(rawInput);
    if (!trimmed) return null;

    if (trimmed.length <= MAX_TOKEN_LENGTH && DISCORD_TOKEN_EXACT_RE.test(trimmed)) {
        return trimmed;
    }

    const parts = trimmed.split(/[:|;,\t\s"']+/);
    for (let i = parts.length - 1; i >= 0; i--) {
        const candidate = parts[i];
        if (!candidate || candidate.length > MAX_TOKEN_LENGTH) continue;
        if (DISCORD_TOKEN_EXACT_RE.test(candidate)) {
            return candidate;
        }
    }

    return null;
}

function parseValidatedToken(rawInput) {
    const normalized = normalizeToken(rawInput);
    if (!normalized) {
        throw createDbError('INVALID_TOKEN', 'Token cannot be empty.');
    }
    const token = extractDiscordToken(normalized);
    if (!token) {
        throw createDbError('INVALID_TOKEN', 'Invalid Discord token format.');
    }
    return token;
}

function parseBulkTokensText(rawText) {
    if (typeof rawText !== 'string') return [];
    const lines = rawText.split(/\r?\n/);
    const entries = [];

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        entries.push({
            line: i + 1,
            raw: trimmed,
        });
    }

    return entries;
}

function mapTokenRow(row) {
    return {
        id: row.id,
        token: row.token,
        username: row.username || null,
        avatarUrl: row.avatar_url || null,
        status: row.status,
        lastError: row.last_error || null,
        messageCount: Number(row.message_count) || 0,
        lastChannelId: row.last_channel_id || null,
        lastMessageTime: row.last_message_time !== null && row.last_message_time !== undefined
            ? Number(row.last_message_time)
            : null,
        createdAt: Number(row.created_at),
    };
}

class DatabaseManager {
    constructor() {
        this._SQL = null;
        this._db = null;
        this._dbPath = null;
        this._initialized = false;
        this._dirty = false;
        this._flushTimer = null;
    }

    async init(dbPath = DEFAULT_DB_PATH) {
        if (this._initialized) return;

        this._dbPath = path.resolve(dbPath);
        const dir = path.dirname(this._dbPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        if (!this._SQL) {
            this._SQL = await initSqlJs();
        }

        if (fs.existsSync(this._dbPath)) {
            const fileBuffer = fs.readFileSync(this._dbPath);
            this._db = new this._SQL.Database(fileBuffer);
        } else {
            this._db = new this._SQL.Database();
        }

        this._initialized = true;
        this._createSchema();
        this._compactTokenIds();
        this._seedDefaults();
        this._persist();
    }

    _ensureInitialized() {
        if (!this._initialized || !this._db) {
            throw new Error('Database has not been initialized. Call db.init() first.');
        }
    }

    _createSchema() {
        this._db.run(`
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS channels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                channel_id TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                token TEXT NOT NULL UNIQUE,
                username TEXT,
                avatar_url TEXT,
                status TEXT NOT NULL DEFAULT 'idle',
                last_error TEXT,
                message_count INTEGER NOT NULL DEFAULT 0,
                last_channel_id TEXT,
                last_message_time INTEGER,
                created_at INTEGER NOT NULL
            );
        `);

        // Migrate existing databases that lack avatar_url
        const cols = this._queryAll('PRAGMA table_info(tokens)');
        if (!cols.some(col => col.name === 'avatar_url')) {
            this._db.run('ALTER TABLE tokens ADD COLUMN avatar_url TEXT');
        }
    }

    _seedDefaults() {
        this._transaction(() => {
            for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
                this._run(
                    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
                    [key, value],
                );
            }

            const existingSecret = this.getSetting('session_secret');
            if (!existingSecret) {
                const secret = crypto.randomBytes(32).toString('hex');
                this._run(
                    'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
                    ['session_secret', secret],
                );
            }
        }, { persist: false });
    }

    _queryAll(sql, params = []) {
        this._ensureInitialized();
        const stmt = this._db.prepare(sql);
        try {
            stmt.bind(params);
            const rows = [];
            while (stmt.step()) {
                rows.push(stmt.getAsObject());
            }
            return rows;
        } finally {
            stmt.free();
        }
    }

    _queryOne(sql, params = []) {
        const rows = this._queryAll(sql, params);
        return rows.length > 0 ? rows[0] : null;
    }

    _run(sql, params = []) {
        this._ensureInitialized();
        const stmt = this._db.prepare(sql);
        try {
            stmt.run(params);
            return this._db.getRowsModified();
        } finally {
            stmt.free();
        }
    }

    _transaction(fn, { persist = true } = {}) {
        this._ensureInitialized();
        this._db.run('BEGIN');
        try {
            const result = fn();
            this._db.run('COMMIT');
            if (persist) {
                this._persist();
            }
            return result;
        } catch (err) {
            try {
                this._db.run('ROLLBACK');
            } catch { }
            throw err;
        }
    }

    _persist() {
        this._ensureInitialized();
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }

        const binary = Buffer.from(this._db.export());
        const tmpPath = `${this._dbPath}.tmp`;

        try {
            fs.writeFileSync(tmpPath, binary);
            fs.renameSync(tmpPath, this._dbPath);
        } catch {
            try {
                fs.writeFileSync(this._dbPath, binary);
            } finally {
                if (fs.existsSync(tmpPath)) {
                    try { fs.unlinkSync(tmpPath); } catch { }
                }
            }
        }

        this._dirty = false;
    }

    _scheduleFlush() {
        this._dirty = true;
        if (this._flushTimer) return;

        this._flushTimer = setTimeout(() => {
            this._flushTimer = null;
            if (this._dirty && this._initialized) {
                this._persist();
            }
        }, 500);

        if (this._flushTimer.unref) {
            this._flushTimer.unref();
        }
    }

    flush() {
        if (this._initialized && this._dirty) {
            this._persist();
        }
    }

    close() {
        if (!this._initialized) return;
        this.flush();
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }
        if (this._db) {
            this._db.close();
            this._db = null;
        }
        this._initialized = false;
    }

    getSetting(key, defaultValue = null) {
        const row = this._queryOne('SELECT value FROM settings WHERE key = ?', [key]);
        return row ? row.value : defaultValue;
    }

    setSetting(key, value) {
        this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, String(value)]);
        this._persist();
    }

    getConfig() {
        const interval = Number(this.getSetting('interval', '60'));
        const port = Number(this.getSetting('port', '3000'));
        const channels = this.getChannelIds();

        return {
            interval: Number.isFinite(interval) && interval > 0 ? interval : 60,
            port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 3000,
            channels,
        };
    }

    updateInterval(seconds) {
        const msg = 'Interval must be a positive number in seconds (up to 86400).';
        if (typeof seconds === 'boolean' || seconds === null || seconds === '') {
            throw createDbError('INVALID_INTERVAL', msg);
        }
        const num = Number(seconds);
        if (!Number.isFinite(num) || num <= 0 || num > 86400) {
            throw createDbError('INVALID_INTERVAL', msg);
        }
        this.setSetting('interval', String(num));
        return num;
    }

    updatePort(port) {
        const msg = 'Port must be an integer between 1 and 65535.';
        if (typeof port === 'boolean' || port === null || port === '') {
            throw createDbError('INVALID_PORT', msg);
        }
        const num = Number(port);
        if (!Number.isInteger(num) || num < 1 || num > 65535) {
            throw createDbError('INVALID_PORT', msg);
        }
        this.setSetting('port', String(num));
        return num;
    }

    getChannels() {
        return this._queryAll('SELECT id, channel_id, created_at FROM channels ORDER BY id ASC').map(row => ({
            id: row.id,
            channelId: row.channel_id,
            createdAt: Number(row.created_at),
        }));
    }

    getChannelIds() {
        return this._queryAll('SELECT channel_id FROM channels ORDER BY id ASC').map(row => row.channel_id);
    }

    addChannel(rawChannelId) {
        const channelId = typeof rawChannelId === 'string' ? rawChannelId.trim() : '';
        if (!/^\d{1,30}$/.test(channelId)) {
            throw createDbError('INVALID_CHANNEL', 'Channel ID must be a valid numeric Discord ID.');
        }

        const existing = this._queryOne('SELECT id FROM channels WHERE channel_id = ?', [channelId]);
        if (existing) {
            throw createDbError('DUPLICATE_CHANNEL', 'Channel ID already exists.');
        }

        const now = Date.now();
        this._run('INSERT INTO channels (channel_id, created_at) VALUES (?, ?)', [channelId, now]);
        this._persist();

        return {
            id: this._queryOne('SELECT last_insert_rowid() AS id').id,
            channelId,
            createdAt: now,
        };
    }

    removeChannel(rawChannelId) {
        const channelId = typeof rawChannelId === 'string' ? rawChannelId.trim() : '';
        const changes = this._run('DELETE FROM channels WHERE channel_id = ?', [channelId]);
        if (changes > 0) {
            this._persist();
        }
        return changes > 0;
    }

    setChannels(channelIds) {
        if (!Array.isArray(channelIds)) {
            throw createDbError('INVALID_CHANNEL', 'Channels must be an array.');
        }

        const cleaned = [];
        const seen = new Set();
        for (const raw of channelIds) {
            const ch = typeof raw === 'string' ? raw.trim() : '';
            if (!ch) continue;
            if (!/^\d{1,30}$/.test(ch)) {
                throw createDbError('INVALID_CHANNEL', `Invalid channel ID: ${ch}`);
            }
            if (!seen.has(ch)) {
                seen.add(ch);
                cleaned.push(ch);
            }
        }

        const now = Date.now();
        this._transaction(() => {
            this._run('DELETE FROM channels');
            for (const ch of cleaned) {
                this._run('INSERT INTO channels (channel_id, created_at) VALUES (?, ?)', [ch, now]);
            }
        });

        return this.getChannelIds();
    }

    getTokens() {
        return this._queryAll('SELECT * FROM tokens ORDER BY id ASC').map(mapTokenRow);
    }

    getTokenById(id) {
        const row = this._queryOne('SELECT * FROM tokens WHERE id = ?', [Number(id)]);
        return row ? mapTokenRow(row) : null;
    }

    _syncTokenSequence() {
        const hasSeq = this._queryOne(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'",
        );
        if (!hasSeq) return;

        const maxRow = this._queryOne('SELECT COALESCE(MAX(id), 0) AS maxId FROM tokens');
        const maxId = Number(maxRow?.maxId) || 0;
        if (maxId === 0) {
            this._run("DELETE FROM sqlite_sequence WHERE name = 'tokens'");
        } else {
            const updated = this._run(
                "UPDATE sqlite_sequence SET seq = ? WHERE name = 'tokens'",
                [maxId],
            );
            if (updated === 0) {
                this._run(
                    "INSERT INTO sqlite_sequence (name, seq) VALUES ('tokens', ?)",
                    [maxId],
                );
            }
        }
    }

    _compactTokenIds() {
        const rows = this._queryAll('SELECT id FROM tokens ORDER BY id ASC');
        const hasGap = rows.some((row, idx) => Number(row.id) !== idx + 1);
        if (!hasGap) {
            this._syncTokenSequence();
            return false;
        }

        this._transaction(() => {
            const hasNonPositive = rows.some(row => Number(row.id) < 1);
            if (hasNonPositive) {
                for (let i = 0; i < rows.length; i++) {
                    this._run('UPDATE tokens SET id = ? WHERE id = ?', [-(i + 1), Number(rows[i].id)]);
                }
                for (let i = 0; i < rows.length; i++) {
                    this._run('UPDATE tokens SET id = ? WHERE id = ?', [i + 1, -(i + 1)]);
                }
            } else {
                for (let i = 0; i < rows.length; i++) {
                    const currentId = Number(rows[i].id);
                    const nextId = i + 1;
                    if (currentId !== nextId) {
                        this._run('UPDATE tokens SET id = ? WHERE id = ?', [nextId, currentId]);
                    }
                }
            }
            this._syncTokenSequence();
        }, { persist: false });
        return true;
    }

    _allocateTokenIds(count) {
        if (count <= 0) return [];
        const existingIds = this._queryAll('SELECT id FROM tokens ORDER BY id ASC')
            .map(row => Number(row.id));
        const allocated = [];
        let candidate = 1;
        let idx = 0;

        while (allocated.length < count) {
            while (idx < existingIds.length && existingIds[idx] < candidate) {
                idx++;
            }
            if (idx < existingIds.length && existingIds[idx] === candidate) {
                candidate++;
                idx++;
            } else {
                allocated.push(candidate);
                candidate++;
            }
        }
        return allocated;
    }

    addToken(rawInput) {
        const token = parseValidatedToken(rawInput);

        const existing = this._queryOne('SELECT id FROM tokens WHERE token = ?', [token]);
        if (existing) {
            throw createDbError('DUPLICATE_TOKEN', 'This token already exists.');
        }

        const now = Date.now();
        let nextId = 1;
        this._transaction(() => {
            [nextId] = this._allocateTokenIds(1);
            this._run(
                `INSERT INTO tokens (id, token, username, avatar_url, status, last_error, message_count, last_channel_id, last_message_time, created_at)
                 VALUES (?, ?, NULL, NULL, 'idle', NULL, 0, NULL, NULL, ?)`,
                [nextId, token, now],
            );
            this._syncTokenSequence();
        });

        return this.getTokenById(nextId);
    }

    addTokensBulk(entries) {
        if (!Array.isArray(entries)) {
            throw createDbError('INVALID_TOKEN', 'Tokens payload must be an array.');
        }

        const existingRows = this._queryAll('SELECT token FROM tokens');
        const seen = new Set(existingRows.map(r => r.token));

        const validToInsert = [];
        const invalid = [];
        let duplicateCount = 0;

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i] || {};
            const lineNum = Number.isInteger(entry.line) ? entry.line : i + 1;
            const rawSource = typeof entry.raw === 'string'
                ? entry.raw
                : (typeof entry.token === 'string' ? entry.token : '');

            const token = extractDiscordToken(rawSource);
            if (!token) {
                invalid.push({ line: lineNum, reason: 'No valid Discord token found' });
                continue;
            }

            if (seen.has(token)) {
                duplicateCount++;
                continue;
            }

            seen.add(token);
            validToInsert.push(token);
        }

        if (validToInsert.length === 0) {
            return {
                totalProcessed: entries.length,
                added: [],
                duplicateCount,
                invalid,
            };
        }

        const now = Date.now();
        let allocatedIds = [];

        this._transaction(() => {
            allocatedIds = this._allocateTokenIds(validToInsert.length);
            for (let i = 0; i < validToInsert.length; i++) {
                this._run(
                    `INSERT INTO tokens (id, token, username, avatar_url, status, last_error, message_count, last_channel_id, last_message_time, created_at)
                     VALUES (?, ?, NULL, NULL, 'idle', NULL, 0, NULL, NULL, ?)`,
                    [allocatedIds[i], validToInsert[i], now],
                );
            }
            this._syncTokenSequence();
        });

        const added = allocatedIds
            .map(id => this.getTokenById(id))
            .filter(Boolean);

        return {
            totalProcessed: entries.length,
            added,
            duplicateCount,
            invalid,
        };
    }

    updateToken(id, rawInput) {
        const numId = Number(id);
        const current = this.getTokenById(numId);
        if (!current) {
            throw createDbError('NOT_FOUND', 'Token not found.');
        }

        const token = parseValidatedToken(rawInput);

        const duplicate = this._queryOne('SELECT id FROM tokens WHERE token = ? AND id != ?', [token, numId]);
        if (duplicate) {
            throw createDbError('DUPLICATE_TOKEN', 'This token already exists.');
        }

        const tokenChanged = token !== current.token;
        if (tokenChanged) {
            this._run(
                `UPDATE tokens SET token = ?, username = NULL, avatar_url = NULL, status = 'idle', last_error = NULL WHERE id = ?`,
                [token, numId],
            );
        } else {
            this._run(
                `UPDATE tokens SET token = ?, status = 'idle', last_error = NULL WHERE id = ?`,
                [token, numId],
            );
        }
        this._persist();

        return this.getTokenById(numId);
    }

    updateTokenRuntime(id, updates = {}) {
        const numId = Number(id);
        const fields = [];
        const params = [];

        if (updates.username !== undefined) {
            fields.push('username = ?');
            params.push(updates.username);
        }
        if (updates.avatarUrl !== undefined) {
            fields.push('avatar_url = ?');
            params.push(updates.avatarUrl);
        }
        if (updates.status !== undefined) {
            fields.push('status = ?');
            params.push(updates.status);
        }
        if (updates.lastError !== undefined) {
            fields.push('last_error = ?');
            params.push(updates.lastError);
        }
        if (updates.lastChannelId !== undefined) {
            fields.push('last_channel_id = ?');
            params.push(updates.lastChannelId);
        }
        if (updates.lastMessageTime !== undefined) {
            fields.push('last_message_time = ?');
            params.push(updates.lastMessageTime);
        }

        if (fields.length === 0) return this.getTokenById(numId);

        params.push(numId);
        this._run(`UPDATE tokens SET ${fields.join(', ')} WHERE id = ?`, params);
        this._scheduleFlush();

        return this.getTokenById(numId);
    }

    incrementTokenMessageCount(id, channelId, timestamp = Date.now()) {
        const numId = Number(id);
        this._transaction(() => {
            this._run(
                `UPDATE tokens
                 SET message_count = message_count + 1,
                     last_channel_id = ?,
                     last_message_time = ?
                 WHERE id = ?`,
                [channelId, timestamp, numId],
            );
            const current = Number(this.getSetting(STAT_KEYS.messagesSent, '0')) || 0;
            this._run(
                'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
                [STAT_KEYS.messagesSent, String(current + 1)],
            );
        }, { persist: false });
        this._scheduleFlush();
    }

    removeToken(id) {
        let removed = false;
        this._transaction(() => {
            const changes = this._run('DELETE FROM tokens WHERE id = ?', [Number(id)]);
            if (changes > 0) {
                removed = true;
                this._syncTokenSequence();
            }
        }, { persist: false });
        if (removed) {
            this._persist();
        }
        return removed;
    }

    getStats() {
        return {
            messagesSent: Number(this.getSetting(STAT_KEYS.messagesSent, '0')) || 0,
            rateLimits: Number(this.getSetting(STAT_KEYS.rateLimits, '0')) || 0,
            replacedTokens: Number(this.getSetting(STAT_KEYS.replacedTokens, '0')) || 0,
            workingSeconds: Number(this.getSetting(STAT_KEYS.workingSeconds, '0')) || 0,
        };
    }

    incrementStat(statName, delta = 1) {
        const key = STAT_KEYS[statName];
        if (!key) {
            throw new Error(`Unknown stat key: ${statName}`);
        }
        const current = Number(this.getSetting(key, '0')) || 0;
        const next = Math.max(0, current + delta);
        this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, String(next)]);
        this._scheduleFlush();
        return next;
    }

    addWorkingSeconds(seconds) {
        const delta = Math.max(0, Math.floor(Number(seconds) || 0));
        if (delta === 0) return this.getStats().workingSeconds;
        return this.incrementStat('workingSeconds', delta);
    }

    getAuthState() {
        const enabled = this.getSetting('auth_enabled', '0') === '1';
        const setupCompleted = this.getSetting('auth_setup_completed', '0') === '1';
        const hash = this.getSetting('auth_password_hash', '');
        const sessionSecret = this.getSetting('session_secret', '');

        return {
            enabled,
            setupCompleted,
            hasPassword: Boolean(hash),
            sessionSecret,
        };
    }

    getPasswordHash() {
        return this.getSetting('auth_password_hash', '') || null;
    }

    setPassword(passwordHash) {
        if (!passwordHash || typeof passwordHash !== 'string') {
            throw new Error('Password hash is required.');
        }
        const newSecret = crypto.randomBytes(32).toString('hex');
        this._transaction(() => {
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['auth_password_hash', passwordHash]);
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['auth_enabled', '1']);
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['auth_setup_completed', '1']);
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['session_secret', newSecret]);
        });
    }

    disablePassword() {
        const newSecret = crypto.randomBytes(32).toString('hex');
        this._transaction(() => {
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['auth_password_hash', '']);
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['auth_enabled', '0']);
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['auth_setup_completed', '1']);
            this._run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['session_secret', newSecret]);
        });
    }

    markSetupSkipped() {
        this.setSetting('auth_setup_completed', '1');
    }
}

module.exports = new DatabaseManager();
module.exports.DatabaseManager = DatabaseManager;
module.exports.normalizeToken = normalizeToken;
module.exports.extractDiscordToken = extractDiscordToken;
module.exports.parseBulkTokensText = parseBulkTokensText;
module.exports.DISCORD_TOKEN_EXACT_RE = DISCORD_TOKEN_EXACT_RE;
