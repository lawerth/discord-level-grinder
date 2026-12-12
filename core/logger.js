'use strict';

const fs = require('fs');
const path = require('path');

const LOG_LEVELS = {
    SUCCESS: 'SUCCESS',
    ERROR: 'ERROR',
    WARNING: 'WARNING',
    INFO: 'INFO',
    DEBUG: 'DEBUG',
    PANEL: 'PANEL',
};

const TERMINAL_COLORS = {
    reset: '\x1b[0m',
    dim: '\x1b[2m',
    INFO: '\x1b[36m',
    SUCCESS: '\x1b[32m',
    WARNING: '\x1b[33m',
    ERROR: '\x1b[31m',
    PANEL: '\x1b[35m',
};

class Logger {
    constructor() {
        this._logDir = process.env.LOG_DIR
            ? path.resolve(process.env.LOG_DIR)
            : path.join(__dirname, '..', 'logs');
        this._logStream = null;
        this._currentLogDate = null;
        this._fileLoggingEnabled = true;

        this._ensureLogDir();
    }

    _ensureLogDir() {
        try {
            if (!fs.existsSync(this._logDir)) {
                fs.mkdirSync(this._logDir, { recursive: true });
            }
        } catch {
            this._fileLoggingEnabled = false;
        }
    }

    _getLogStream() {
        if (!this._fileLoggingEnabled) return null;

        const today = new Date().toISOString().slice(0, 10);

        if (this._currentLogDate !== today) {
            if (this._logStream) {
                try { this._logStream.end(); } catch { }
            }

            this._currentLogDate = today;
            const filePath = path.join(this._logDir, `${today}.log`);

            try {
                this._logStream = fs.createWriteStream(filePath, { flags: 'a' });
                this._logStream.on('error', () => {
                    this._fileLoggingEnabled = false;
                    this._logStream = null;
                });
            } catch {
                this._fileLoggingEnabled = false;
                this._logStream = null;
            }
        }

        return this._logStream;
    }

    _timestamp() {
        const now = new Date();
        const h = String(now.getHours()).padStart(2, '0');
        const m = String(now.getMinutes()).padStart(2, '0');
        const s = String(now.getSeconds()).padStart(2, '0');
        return `${h}:${m}:${s}`;
    }

    _writeToFile(level, message, id) {
        const label = LOG_LEVELS[level] || LOG_LEVELS.INFO;
        const ts = this._timestamp();
        const idPart = id !== undefined ? ` [${id}]` : '';
        const plainLine = `${ts} [${label}]${idPart} ${message}\n`;

        const stream = this._getLogStream();
        if (stream) {
            stream.write(plainLine);
        }
    }

    panel(message, level = 'INFO') {
        const label = LOG_LEVELS[level] || LOG_LEVELS.INFO;
        const ts = this._timestamp();

        this._writeToFile(label, message);

        const useColor = Boolean(process.stdout.isTTY);
        const line = useColor
            ? `${TERMINAL_COLORS.dim}${ts}${TERMINAL_COLORS.reset} ${TERMINAL_COLORS[label] || TERMINAL_COLORS.INFO}[${label}]${TERMINAL_COLORS.reset} ${message}`
            : `${ts} [${label}] ${message}`;

        if (label === 'ERROR') {
            console.error(line);
        } else {
            console.log(line);
        }
    }

    success(message, id) {
        this._writeToFile('SUCCESS', message, id);
    }

    error(message, id) {
        this._writeToFile('ERROR', message, id);
    }

    warning(message, id) {
        this._writeToFile('WARNING', message, id);
    }

    info(message, id) {
        this._writeToFile('INFO', message, id);
    }

    debug(message, id) {
        this._writeToFile('DEBUG', message, id);
    }

    close() {
        if (this._logStream) {
            try { this._logStream.end(); } catch { }
            this._logStream = null;
        }
    }
}

module.exports = new Logger();
