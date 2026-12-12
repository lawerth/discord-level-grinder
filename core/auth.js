'use strict';

const crypto = require('crypto');
const db = require('./db');

const SESSION_COOKIE_NAME = 'dlg_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

function sha256Buffer(value) {
    return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function timingSafeEqualString(a, b) {
    return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function scryptAsync(password, salt) {
    return new Promise((resolve, reject) => {
        crypto.scrypt(password, salt, 64, (err, derivedKey) => {
            if (err) reject(err);
            else resolve(derivedKey);
        });
    });
}

function createAuthError(code, message, extra = {}) {
    const err = new Error(message);
    err.code = code;
    Object.assign(err, extra);
    return err;
}

class AuthManager {
    constructor() {
        this._setupKey = null;
        this._attempts = new Map();
        this._revokedNonces = new Map();
    }

    initSetupKey() {
        const authState = db.getAuthState();
        if (authState.setupCompleted) {
            this._setupKey = null;
            return null;
        }
        if (!this._setupKey) {
            this._setupKey = crypto.randomBytes(6).toString('hex').toUpperCase();
        }
        return this._setupKey;
    }

    validatePasswordStrength(password) {
        if (typeof password !== 'string') {
            throw createAuthError('INVALID_PASSWORD', 'Password must be a string.');
        }
        if (password.length < MIN_PASSWORD_LENGTH) {
            throw createAuthError(
                'INVALID_PASSWORD',
                `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
            );
        }
        if (password.length > MAX_PASSWORD_LENGTH) {
            throw createAuthError(
                'INVALID_PASSWORD',
                `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`,
            );
        }
        if (password.trim().length === 0) {
            throw createAuthError('INVALID_PASSWORD', 'Password cannot be only whitespace.');
        }
    }

    async hashPassword(password) {
        this.validatePasswordStrength(password);
        const salt = crypto.randomBytes(16).toString('hex');
        const derived = await scryptAsync(password, salt);
        return `scrypt:${salt}:${derived.toString('hex')}`;
    }

    async verifyPassword(password, storedHash) {
        if (typeof password !== 'string' || typeof storedHash !== 'string') {
            return false;
        }
        const parts = storedHash.split(':');
        if (parts.length !== 3 || parts[0] !== 'scrypt') {
            return false;
        }
        const [, salt, hashHex] = parts;
        if (!salt || !hashHex) return false;

        try {
            const derived = await scryptAsync(password, salt);
            const expected = Buffer.from(hashHex, 'hex');
            if (derived.length !== expected.length) return false;
            return crypto.timingSafeEqual(derived, expected);
        } catch {
            return false;
        }
    }

    createSessionToken(sessionSecret) {
        const payload = {
            exp: Date.now() + SESSION_TTL_MS,
            n: crypto.randomBytes(8).toString('hex'),
        };
        const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
        const sig = crypto
            .createHmac('sha256', sessionSecret)
            .update(payloadB64)
            .digest('base64url');
        return `${payloadB64}.${sig}`;
    }

    verifySessionToken(token, sessionSecret) {
        if (typeof token !== 'string' || !sessionSecret) return false;
        const parts = token.split('.');
        if (parts.length !== 2) return false;

        const [payloadB64, sig] = parts;
        if (!payloadB64 || !sig) return false;

        const expectedSig = crypto
            .createHmac('sha256', sessionSecret)
            .update(payloadB64)
            .digest('base64url');

        if (!timingSafeEqualString(sig, expectedSig)) {
            return false;
        }

        try {
            const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
            if (typeof decoded.exp !== 'number' || Date.now() >= decoded.exp) {
                return false;
            }
            if (decoded.n && this._revokedNonces.has(decoded.n)) {
                return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    revokeRequestSession(req) {
        const cookies = this.parseCookies(req.headers.cookie);
        const token = cookies[SESSION_COOKIE_NAME];
        if (typeof token !== 'string') return;
        const parts = token.split('.');
        if (parts.length !== 2) return;
        try {
            const decoded = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
            if (decoded.n && typeof decoded.exp === 'number') {
                const now = Date.now();
                if (this._revokedNonces.size > 200) {
                    for (const [n, exp] of this._revokedNonces) {
                        if (now >= exp) this._revokedNonces.delete(n);
                    }
                }
                this._revokedNonces.set(decoded.n, decoded.exp);
            }
        } catch { }
    }

    parseCookies(cookieHeader) {
        const result = {};
        if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
            return result;
        }
        for (const pair of cookieHeader.split(';')) {
            const eqIdx = pair.indexOf('=');
            if (eqIdx === -1) continue;
            const key = pair.slice(0, eqIdx).trim();
            const val = pair.slice(eqIdx + 1).trim();
            if (!key) continue;
            try {
                result[key] = decodeURIComponent(val);
            } catch {
                result[key] = val;
            }
        }
        return result;
    }

    isRequestAuthenticated(req) {
        const authState = db.getAuthState();
        if (!authState.setupCompleted) return false;
        if (!authState.enabled) return true;

        const cookies = this.parseCookies(req.headers.cookie);
        const token = cookies[SESSION_COOKIE_NAME];
        return this.verifySessionToken(token, authState.sessionSecret);
    }

    setSessionCookie(res, token) {
        const maxAge = Math.floor(SESSION_TTL_MS / 1000);
        res.setHeader(
            'Set-Cookie',
            `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`,
        );
    }

    clearSessionCookie(res) {
        res.setHeader(
            'Set-Cookie',
            `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
        );
    }

    _pruneAttempts(now) {
        if (this._attempts.size < 100) return;
        for (const [ip, entry] of this._attempts) {
            if (now >= entry.resetAt) {
                this._attempts.delete(ip);
            }
        }
    }

    getClientIp(req) {
        return req.ip || req.socket?.remoteAddress || 'unknown';
    }

    checkRateLimit(ip) {
        const now = Date.now();
        this._pruneAttempts(now);

        const entry = this._attempts.get(ip);
        if (!entry) return;

        if (now >= entry.resetAt) {
            this._attempts.delete(ip);
            return;
        }

        if (entry.count >= MAX_FAILED_ATTEMPTS) {
            const retrySeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            const retryMinutes = Math.ceil(retrySeconds / 60);
            throw createAuthError(
                'RATE_LIMITED',
                `Too many failed attempts. Try again in ${retryMinutes} minute(s).`,
                { retryAfter: retrySeconds },
            );
        }
    }

    recordFailure(ip) {
        const now = Date.now();
        const existing = this._attempts.get(ip);
        if (!existing || now >= existing.resetAt) {
            this._attempts.set(ip, { count: 1, resetAt: now + LOCKOUT_MS });
        } else {
            existing.count += 1;
        }
    }

    clearFailures(ip) {
        this._attempts.delete(ip);
    }

    async completeSetup({ setupKey, enablePassword, password }, ip) {
        const authState = db.getAuthState();
        if (authState.setupCompleted) {
            throw createAuthError('INVALID_STATE', 'Initial setup has already been completed.');
        }

        this.checkRateLimit(ip);

        const expectedKey = this.initSetupKey();
        const providedKey = typeof setupKey === 'string' ? setupKey.trim().toUpperCase() : '';
        if (!providedKey || !expectedKey || !timingSafeEqualString(providedKey, expectedKey)) {
            this.recordFailure(ip);
            throw createAuthError('INVALID_CREDENTIALS', 'Invalid setup key.');
        }

        if (enablePassword) {
            const hash = await this.hashPassword(password);
            db.setPassword(hash);
            this._setupKey = null;
            this.clearFailures(ip);
            const updatedAuth = db.getAuthState();
            return {
                passwordEnabled: true,
                sessionToken: this.createSessionToken(updatedAuth.sessionSecret),
            };
        }

        db.markSetupSkipped();
        this._setupKey = null;
        this.clearFailures(ip);
        return {
            passwordEnabled: false,
            sessionToken: null,
        };
    }

    async login(password, ip) {
        const authState = db.getAuthState();
        if (!authState.setupCompleted) {
            throw createAuthError('SETUP_REQUIRED', 'Initial setup required.');
        }
        if (!authState.enabled) {
            return { sessionToken: null };
        }

        this.checkRateLimit(ip);

        const storedHash = db.getPasswordHash();
        const valid = await this.verifyPassword(password, storedHash);
        if (!valid) {
            this.recordFailure(ip);
            throw createAuthError('INVALID_CREDENTIALS', 'Incorrect password.');
        }

        this.clearFailures(ip);
        return {
            sessionToken: this.createSessionToken(authState.sessionSecret),
        };
    }

    async updatePasswordSettings({ currentPassword, newPassword, disable }, ip = 'unknown') {
        const authState = db.getAuthState();
        if (!authState.setupCompleted) {
            throw createAuthError('SETUP_REQUIRED', 'Initial setup required.');
        }

        if (authState.enabled) {
            this.checkRateLimit(ip);
            const storedHash = db.getPasswordHash();
            const valid = await this.verifyPassword(currentPassword, storedHash);
            if (!valid) {
                this.recordFailure(ip);
                throw createAuthError('INVALID_CREDENTIALS', 'Current password is incorrect.');
            }
            this.clearFailures(ip);
        }

        if (disable) {
            db.disablePassword();
            return {
                passwordEnabled: false,
                sessionToken: null,
            };
        }

        const hash = await this.hashPassword(newPassword);
        db.setPassword(hash);
        const updatedAuth = db.getAuthState();
        return {
            passwordEnabled: true,
            sessionToken: this.createSessionToken(updatedAuth.sessionSecret),
        };
    }
}

module.exports = new AuthManager();
module.exports.AuthManager = AuthManager;
module.exports.SESSION_COOKIE_NAME = SESSION_COOKIE_NAME;
