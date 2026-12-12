'use strict';

const STRINGS = {
    statusLabels: {
        stopped: 'Stopped',
        starting: 'Starting',
        running: 'Running',
        paused: 'Paused',
        stopping: 'Stopping',
    },
    accountStatusLabels: {
        idle: 'Idle',
        pending: 'Connecting',
        active: 'Active',
        invalid: 'Invalid',
    },
    messages: {
        setupPasswordsMismatch: 'Passwords do not match.',
        setupSuccess: 'Panel setup completed.',
        loginSuccess: 'Signed in.',
        loggedOut: 'Signed out.',
        engineStarted: 'Engine started.',
        enginePaused: 'Automated messaging paused.',
        engineResumed: 'Automated messaging resumed.',
        engineStopped: 'Engine stopped.',
        tokenAdded: 'Token added.',
        tokenReplaced: 'Token replaced.',
        tokenRemoved: 'Token removed.',
        intervalSaved: 'Message interval updated.',
        channelAdded: 'Channel added.',
        channelRemoved: 'Channel removed.',
        passwordEnabled: 'Password protection enabled.',
        passwordUpdated: 'Password updated.',
        passwordDisabled: 'Password protection disabled.',
        portSaved: 'Port configuration saved.',
        confirmDeleteToken: 'Remove this token from the database? Any active connection for this account will be closed.',
        confirmDeleteChannel: 'Remove this channel ID from the target channel list?',
        confirmDisablePassword: 'Disable panel password protection? Anyone able to reach this host and port will have access.',
    },
};

const THEME_STORAGE_KEY = 'dlg_theme';
const ACCOUNT_PAGE_SIZE_KEY = 'dlg_accounts_page_size';
const ALLOWED_PAGE_SIZES = [10, 20, 50, 100];
const DEFAULT_PAGE_SIZE = 20;

const appState = {
    auth: null,
    snapshot: null,
    activeTab: 'overview',
    eventSource: null,
    replaceTargetId: null,
    confirmCallback: null,
    themePref: 'dark',
    knownAccountIds: null,
    knownChannels: null,
    accountSearchQuery: '',
    accountPage: 1,
    accountPageSize: DEFAULT_PAGE_SIZE,
};

function resolveTheme(pref) {
    if (pref === 'system') {
        const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
        return prefersLight ? 'light' : 'dark';
    }
    return pref === 'light' ? 'light' : 'dark';
}

function applyTheme(pref) {
    const valid = ['system', 'light', 'dark'];
    const choice = valid.includes(pref) ? pref : 'dark';
    appState.themePref = choice;
    try {
        localStorage.setItem(THEME_STORAGE_KEY, choice);
    } catch { }

    const resolved = resolveTheme(choice);
    const root = document.documentElement;
    root.classList.remove('dark-theme', 'light-theme');
    root.classList.add(`${resolved}-theme`);
    root.dataset.themePref = choice;

    document.querySelectorAll('.theme-btn').forEach(btn => {
        const active = btn.dataset.themeChoice === choice;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
}

function switchThemeAnimated(choice, triggerEl) {
    if (choice === appState.themePref) return;

    const prevResolved = resolveTheme(appState.themePref);
    const nextResolved = resolveTheme(choice);
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (
        prevResolved === nextResolved ||
        reducedMotion ||
        typeof document.startViewTransition !== 'function'
    ) {
        applyTheme(choice);
        return;
    }

    const rect = triggerEl ? triggerEl.getBoundingClientRect() : null;
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect ? rect.top + rect.height / 2 : 0;
    const maxRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
    );

    const root = document.documentElement;
    root.classList.add('theme-vt-active');

    let transition;
    try {
        transition = document.startViewTransition(() => {
            applyTheme(choice);
        });
    } catch {
        root.classList.remove('theme-vt-active');
        applyTheme(choice);
        return;
    }

    transition.ready
        .then(() => {
            root.animate(
                {
                    clipPath: [
                        `circle(0px at ${x}px ${y}px)`,
                        `circle(${maxRadius}px at ${x}px ${y}px)`,
                    ],
                },
                {
                    duration: 380,
                    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                    pseudoElement: '::view-transition-new(root)',
                },
            );
        })
        .catch(() => { });

    transition.finished.finally(() => {
        root.classList.remove('theme-vt-active');
    });
}

function initTheme() {
    let saved = 'dark';
    try {
        saved = localStorage.getItem(THEME_STORAGE_KEY) || 'dark';
    } catch { }
    applyTheme(saved);

    if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        const onSystemChange = () => {
            if (appState.themePref === 'system') {
                applyTheme('system');
            }
        };
        if (typeof mq.addEventListener === 'function') {
            mq.addEventListener('change', onSystemChange);
        }
    }
}

const $ = (id) => document.getElementById(id);

function createEyeSvg(isOff) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    if (isOff) {
        svg.classList.add('icon-eye-off');
        const p1 = document.createElementNS(ns, 'path');
        p1.setAttribute('d', 'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49');
        const p2 = document.createElementNS(ns, 'path');
        p2.setAttribute('d', 'M14.084 14.158a3 3 0 0 1-4.242-4.242');
        const p3 = document.createElementNS(ns, 'path');
        p3.setAttribute('d', 'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143');
        const p4 = document.createElementNS(ns, 'path');
        p4.setAttribute('d', 'm2 2 20 20');
        svg.append(p1, p2, p3, p4);
    } else {
        svg.classList.add('icon-eye');
        const p1 = document.createElementNS(ns, 'path');
        p1.setAttribute('d', 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0');
        const circle = document.createElementNS(ns, 'circle');
        circle.setAttribute('cx', '12');
        circle.setAttribute('cy', '12');
        circle.setAttribute('r', '3');
        svg.append(p1, circle);
    }
    return svg;
}

function setSecretVisibility(input, visible) {
    if (!input) return;
    input.type = visible ? 'text' : 'password';
    const wrap = input.closest('.input-secret-wrap');
    if (!wrap) return;
    const btn = wrap.querySelector('.input-eye-btn');
    if (!btn) return;
    btn.setAttribute('aria-pressed', String(visible));
    btn.setAttribute('aria-label', visible ? 'Hide value' : 'Show value');
    btn.title = visible ? 'Hide' : 'Show';
}

function initSecretToggles() {
    document.querySelectorAll('input[data-secret-toggle]').forEach(input => {
        if (input.parentElement?.classList.contains('input-secret-wrap')) return;

        const wrap = document.createElement('div');
        wrap.className = 'input-secret-wrap';
        input.parentNode.insertBefore(wrap, input);
        wrap.appendChild(input);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'input-eye-btn';
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', 'Show value');
        btn.title = 'Show';
        btn.append(createEyeSvg(false), createEyeSvg(true));
        btn.addEventListener('click', () => {
            const nextVisible = input.type === 'password';
            setSecretVisibility(input, nextVisible);
        });
        wrap.appendChild(btn);
    });
}

function showToast(message, type = 'info') {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
        el.classList.add('toast-leaving');
        setTimeout(() => el.remove(), 170);
    }, 3450);
}

function formatDuration(totalSeconds) {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const days = Math.floor(sec / 86400);
    const hours = Math.floor((sec % 86400) / 3600);
    const minutes = Math.floor((sec % 3600) / 60);
    const seconds = sec % 60;

    if (days > 0) return `${days}d ${hours}h ${minutes}m`;
    if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
    if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    return `${seconds}s`;
}

function formatTimestamp(ms) {
    if (!ms) return '—';
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function isSafeDiscordAvatarUrl(url) {
    if (typeof url !== 'string') return false;
    return url.startsWith('https://cdn.discordapp.com/') || url.startsWith('https://media.discordapp.net/');
}

function getAccountInitial(username) {
    if (typeof username === 'string' && username.trim().length > 0 && username !== 'Unknown') {
        return username.trim()[0].toUpperCase();
    }
    return '?';
}

function formatNumber(n) {
    return (Number(n) || 0).toLocaleString('en-US');
}

async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined && typeof options.body !== 'string') {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(options.body);
    }

    const res = await fetch(url, {
        ...options,
        headers,
        credentials: 'same-origin',
    });

    let data = null;
    try {
        data = await res.json();
    } catch { }

    if (!res.ok) {
        if (
            (res.status === 401 && data?.code === 'UNAUTHORIZED') ||
            (res.status === 403 && data?.code === 'SETUP_REQUIRED')
        ) {
            disconnectSSE();
            await refreshAuthAndRoute();
        }
        const err = new Error(data?.error || `Request failed (${res.status})`);
        err.code = data?.code || 'REQUEST_ERROR';
        err.status = res.status;
        throw err;
    }

    return data;
}

function positionSlidingEl(el, left, width, instant) {
    if (instant) {
        el.classList.add('no-transition');
    }
    el.style.transform = `translateX(${left}px)`;
    el.style.width = `${width}px`;
    if (instant) {
        el.getBoundingClientRect();
        el.classList.remove('no-transition');
    }
}

function updateTabIndicator(instant = false) {
    const indicator = $('tab-indicator');
    const activeBtn = document.querySelector(`.tab-btn[data-tab="${appState.activeTab}"]`);
    if (!indicator || !activeBtn || $('view-app').classList.contains('hidden')) return;

    const cs = window.getComputedStyle(activeBtn);
    const padLeft = parseFloat(cs.paddingLeft) || 12;
    const padRight = parseFloat(cs.paddingRight) || 12;
    const left = activeBtn.offsetLeft + padLeft;
    const width = Math.max(0, activeBtn.offsetWidth - padLeft - padRight);
    positionSlidingEl(indicator, left, width, instant);
}

function updateModeThumb(instant = false) {
    const thumb = $('mode-thumb');
    const activeBtn = document.querySelector('.mode-btn.active');
    if (!thumb || !activeBtn || $('view-app').classList.contains('hidden')) return;
    if (activeBtn.offsetWidth <= 0) return;

    positionSlidingEl(thumb, activeBtn.offsetLeft, activeBtn.offsetWidth, instant);
}

function updatePageSizeThumb(instant = false) {
    const thumb = $('page-size-thumb');
    const activeBtn = document.querySelector('.page-size-btn.active');
    const bar = $('accounts-pagination-bar');
    if (!thumb || !activeBtn || !bar || bar.classList.contains('hidden') || $('view-app').classList.contains('hidden')) return;
    if (activeBtn.offsetWidth <= 0) return;

    positionSlidingEl(thumb, activeBtn.offsetLeft, activeBtn.offsetWidth, instant);
}

function showView(viewId) {
    for (const id of ['view-setup', 'view-login', 'view-app']) {
        $(id).classList.toggle('hidden', id !== viewId);
    }
    $('auth-theme-bar').classList.toggle('hidden', viewId === 'view-app');
    if (viewId === 'view-app') {
        requestAnimationFrame(() => {
            updateTabIndicator(true);
            updateModeThumb(true);
            updatePageSizeThumb(true);
        });
    } else if (appState.accountSearchQuery) {
        setAccountSearchQuery('', { syncInput: true });
    }
}

function setActiveTab(tabName) {
    const valid = ['overview', 'accounts', 'configuration', 'settings'];
    const target = valid.includes(tabName) ? tabName : 'overview';
    appState.activeTab = target;

    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === target);
    });
    document.querySelectorAll('.tab-panel').forEach(panel => {
        panel.classList.toggle('hidden', panel.id !== `tab-${target}`);
    });
    requestAnimationFrame(() => {
        updateTabIndicator(false);
        if (target === 'accounts') {
            updateModeThumb(true);
            updatePageSizeThumb(true);
        }
    });
}

function connectSSE() {
    disconnectSSE();
    const es = new EventSource('/api/events', { withCredentials: true });
    appState.eventSource = es;

    es.addEventListener('snapshot', (event) => {
        try {
            const snap = JSON.parse(event.data);
            appState.snapshot = snap;
            renderSnapshot(snap);
        } catch { }
    });

    es.onerror = () => {
        if (appState.eventSource !== es) return;
        if (es.readyState === EventSource.CLOSED) {
            setTimeout(() => {
                if (appState.auth?.authenticated) {
                    refreshAuthAndRoute();
                }
            }, 1500);
        }
    };
}

function disconnectSSE() {
    if (appState.eventSource) {
        appState.eventSource.close();
        appState.eventSource = null;
    }
}

function renderSnapshot(snap) {
    if (!snap) return;

    const status = snap.engineStatus || 'stopped';
    const statusLabel = STRINGS.statusLabels[status] || status;

    const headerPill = $('header-engine-pill');
    headerPill.className = `status-pill status-${status}`;
    $('header-engine-text').textContent = statusLabel;

    const netOnline = snap.networkOnline !== false;
    const netPill = $('header-network-pill');
    netPill.className = `status-pill ${netOnline ? 'status-online' : 'status-offline'}`;
    $('header-network-text').textContent = netOnline ? 'Online' : 'Offline';

    const showLogout = Boolean(snap.panel?.passwordEnabled);
    $('btn-logout').classList.toggle('hidden', !showLogout);

    const countEl = $('tab-accounts-count');
    const nextCount = String(snap.totalAccounts || 0);
    if (countEl.textContent !== nextCount) {
        countEl.textContent = nextCount;
        requestAnimationFrame(() => updateTabIndicator(true));
    }

    const btnStart = $('btn-start');
    const btnPause = $('btn-pause');
    const btnResume = $('btn-resume');
    const btnStop = $('btn-stop');

    const isStopped = status === 'stopped';
    const isStarting = status === 'starting';
    const isRunning = status === 'running';
    const isPaused = status === 'paused';
    const isStopping = status === 'stopping';

    btnStart.classList.toggle('hidden', !isStopped && !isStarting);
    btnStart.disabled = isStarting;
    btnStart.textContent = isStarting ? 'Starting...' : 'Start';

    btnPause.classList.toggle('hidden', !isRunning);
    btnResume.classList.toggle('hidden', !isPaused);

    btnStop.classList.toggle('hidden', isStopped);
    btnStop.disabled = isStopping;
    btnStop.textContent = isStopping ? 'Stopping...' : 'Stop';

    const invalidCount = snap.invalidTokens || 0;
    const invalidBanner = $('overview-invalid-banner');
    invalidBanner.classList.toggle('hidden', invalidCount === 0);
    if (invalidCount > 0) {
        const names = (snap.invalidAccounts || [])
            .map(a => a.username && a.username !== 'Unknown' ? `${a.username} (#${a.id})` : `#${a.id}`)
            .join(', ');
        $('overview-invalid-text').textContent =
            `${invalidCount} account(s) failed authentication: ${names}.`;
    }

    const setupHint = $('overview-setup-hint');
    const missing = [];
    if ((snap.totalAccounts || 0) === 0) missing.push('at least one token in Accounts');
    if ((snap.activeChannels || 0) === 0) missing.push('at least one channel ID in Configuration');
    setupHint.classList.toggle('hidden', !isStopped || missing.length === 0);
    if (isStopped && missing.length > 0) {
        $('overview-setup-hint-text').textContent = `Add ${missing.join(' and ')} before starting.`;
    }

    $('stat-active-accounts').textContent = `${formatNumber(snap.activeAccounts)} / ${formatNumber(snap.totalAccounts)}`;
    $('stat-accounts-meta').textContent = status === 'paused' ? 'Connected (paused)' : 'Connected & sending';
    $('stat-messages-sent').textContent = formatNumber(snap.messagesSent);
    $('stat-working-time').textContent = formatDuration(snap.workingSeconds);
    $('stat-memory').textContent = `${formatNumber(snap.memoryMB)} MB`;

    $('stat-network-dot').className = `status-dot ${netOnline ? 'dot-green' : 'dot-red'}`;
    $('stat-network-text').textContent = netOnline ? 'Online' : 'Offline';

    $('stat-channels').textContent = formatNumber(snap.activeChannels);
    $('stat-interval-meta').textContent = `Interval: ${snap.config?.interval ?? 60}s`;
    $('stat-invalid-tokens').textContent = formatNumber(snap.invalidTokens);
    $('stat-replaced-tokens').textContent = formatNumber(snap.replacedTokens);
    $('stat-rate-limits').textContent = formatNumber(snap.rateLimits);

    renderAccounts(snap.accounts || []);
    renderConfig(snap.config || { interval: 60, channels: [] });
    renderSettings(snap.panel || {});
}

function normalizeAccountSearchQuery(raw) {
    return String(raw || '').trim().toLowerCase();
}

function matchesAccountQuery(acc, query) {
    if (!query) return true;
    const terms = query.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return true;

    const statusKey = String(acc.status || 'idle').toLowerCase();
    const statusLabel = String(STRINGS.accountStatusLabels[statusKey] || statusKey).toLowerCase();
    const haystack = [
        `#${acc.id}`,
        String(acc.id),
        acc.username || 'not connected yet',
        acc.maskedToken || '',
        statusKey,
        statusLabel,
        acc.lastError || '',
        acc.lastChannelId || '',
    ].join(' ').toLowerCase();

    return terms.every(term => haystack.includes(term));
}

function getPaginationItems(currentPage, totalPages) {
    if (totalPages <= 7) {
        return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    if (currentPage <= 4) {
        return [1, 2, 3, 4, 5, '...', totalPages];
    }
    if (currentPage >= totalPages - 3) {
        return [1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
    }
    return [1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages];
}

function syncPageSizeButtons(pageSize, { animate = false } = {}) {
    document.querySelectorAll('.page-size-btn').forEach(btn => {
        const isActive = Number(btn.dataset.pageSize) === pageSize;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
    });
    requestAnimationFrame(() => updatePageSizeThumb(!animate));
}

function renderAccountsPagination({ totalCount, matchedCount, page, pageSize, totalPages, startIdx, endIdx, hasQuery }) {
    const bar = $('accounts-pagination-bar');
    if (!bar) return;

    if (totalCount === 0 || matchedCount === 0) {
        bar.classList.add('hidden');
        return;
    }

    const wasHidden = bar.classList.contains('hidden');
    bar.classList.remove('hidden');
    $('accounts-range-summary').textContent = hasQuery
        ? `Showing ${startIdx + 1}–${endIdx} of ${matchedCount} matches`
        : `Showing ${startIdx + 1}–${endIdx} of ${matchedCount}`;

    if (wasHidden) {
        syncPageSizeButtons(pageSize, { animate: false });
    }

    $('btn-page-prev').disabled = page <= 1;
    $('btn-page-next').disabled = page >= totalPages;
    $('accounts-page-compact').textContent = `Page ${page} of ${totalPages}`;

    const pagesEl = $('accounts-pagination-pages');
    const renderKey = `${page}:${totalPages}`;
    if (pagesEl.dataset.renderKey === renderKey) return;

    pagesEl.dataset.renderKey = renderKey;
    pagesEl.innerHTML = '';

    for (const item of getPaginationItems(page, totalPages)) {
        if (item === '...') {
            const dots = document.createElement('span');
            dots.className = 'pagination-ellipsis';
            dots.setAttribute('aria-hidden', 'true');
            dots.textContent = '…';
            pagesEl.appendChild(dots);
            continue;
        }

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn btn-xs pagination-page-btn${item === page ? ' active' : ''}`;
        btn.textContent = String(item);
        btn.setAttribute('aria-label', `Page ${item}`);
        if (item === page) {
            btn.setAttribute('aria-current', 'page');
        } else {
            btn.addEventListener('click', () => setAccountPage(item));
        }
        pagesEl.appendChild(btn);
    }
}

function triggerTablePageAnimation() {
    const tbody = $('accounts-tbody');
    if (!tbody) return;
    tbody.classList.remove('tbody-page-in');
    void tbody.offsetWidth;
    tbody.classList.add('tbody-page-in');
}

function setAccountPage(nextPage, { scrollIntoView = true } = {}) {
    const parsed = Math.max(1, Math.floor(Number(nextPage) || 1));
    if (parsed === appState.accountPage) return;

    appState.accountPage = parsed;
    if (appState.snapshot) {
        applyAccountFilter(appState.snapshot.accounts || []);
        triggerTablePageAnimation();
    }

    if (scrollIntoView) {
        const card = $('accounts-card');
        if (card) {
            const rect = card.getBoundingClientRect();
            if (rect.top < 116) {
                const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                card.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
            }
        }
    }
}

function setAccountPageSize(rawSize) {
    const size = Number(rawSize);
    if (!ALLOWED_PAGE_SIZES.includes(size) || size === appState.accountPageSize) return;

    const firstVisibleIndex = (appState.accountPage - 1) * appState.accountPageSize;
    appState.accountPageSize = size;
    appState.accountPage = Math.floor(firstVisibleIndex / size) + 1;

    try {
        localStorage.setItem(ACCOUNT_PAGE_SIZE_KEY, String(size));
    } catch { }

    syncPageSizeButtons(size, { animate: true });

    if (appState.snapshot) {
        applyAccountFilter(appState.snapshot.accounts || []);
        triggerTablePageAnimation();
    }
}

function initAccountPagination() {
    let savedSize = DEFAULT_PAGE_SIZE;
    try {
        const parsed = Number(localStorage.getItem(ACCOUNT_PAGE_SIZE_KEY));
        if (ALLOWED_PAGE_SIZES.includes(parsed)) {
            savedSize = parsed;
        }
    } catch { }

    appState.accountPageSize = savedSize;
    syncPageSizeButtons(savedSize, { animate: false });
}

function applyAccountFilter(accounts) {
    const tbody = $('accounts-tbody');
    const summaryEl = $('accounts-summary');
    const list = Array.isArray(accounts) ? accounts : [];
    const rawQuery = appState.accountSearchQuery.trim();
    const query = normalizeAccountSearchQuery(rawQuery);

    if (list.length === 0) {
        appState.accountPage = 1;
        summaryEl.textContent = '0 total';
        $('accounts-no-match-row')?.remove();
        renderAccountsPagination({ totalCount: 0, matchedCount: 0 });
        return;
    }

    const matchedAccounts = [];
    for (const acc of list) {
        if (matchesAccountQuery(acc, query)) {
            matchedAccounts.push(acc);
        }
    }

    const matchedCount = matchedAccounts.length;
    const pageSize = ALLOWED_PAGE_SIZES.includes(appState.accountPageSize)
        ? appState.accountPageSize
        : DEFAULT_PAGE_SIZE;
    const totalPages = Math.max(1, Math.ceil(matchedCount / pageSize));
    const currentPage = Math.min(Math.max(1, appState.accountPage), totalPages);
    appState.accountPage = currentPage;

    const startIdx = matchedCount > 0 ? (currentPage - 1) * pageSize : 0;
    const endIdx = Math.min(matchedCount, startIdx + pageSize);
    const pageIds = new Set();
    for (let i = startIdx; i < endIdx; i++) {
        pageIds.add(matchedAccounts[i].id);
    }

    let lastVisibleRow = null;
    for (const row of tbody.querySelectorAll('tr[data-account-id]')) {
        row.classList.remove('is-last-visible');
        const matched = pageIds.has(Number(row.dataset.accountId));
        row.classList.toggle('hidden', !matched);
        if (matched) {
            lastVisibleRow = row;
        }
    }
    if (lastVisibleRow) {
        lastVisibleRow.classList.add('is-last-visible');
    }

    summaryEl.textContent = query
        ? `${matchedCount} / ${list.length} matching`
        : `${list.length} total`;

    const existingNoMatch = $('accounts-no-match-row');
    if (matchedCount === 0) {
        if (existingNoMatch) {
            const querySpan = existingNoMatch.querySelector('.search-empty-query');
            if (querySpan) querySpan.textContent = rawQuery;
        } else {
            const tr = document.createElement('tr');
            tr.id = 'accounts-no-match-row';

            const td = document.createElement('td');
            td.colSpan = 8;
            td.className = 'empty-cell';

            const wrap = document.createElement('div');
            wrap.className = 'search-empty-content';

            const msg = document.createElement('div');
            msg.className = 'search-empty-text';
            const prefix = document.createTextNode('No accounts matching "');
            const querySpan = document.createElement('span');
            querySpan.className = 'mono search-empty-query';
            querySpan.textContent = rawQuery;
            const suffix = document.createTextNode('".');
            msg.append(prefix, querySpan, suffix);

            const resetBtn = document.createElement('button');
            resetBtn.type = 'button';
            resetBtn.className = 'btn btn-secondary btn-xs';
            resetBtn.textContent = 'Clear Search';
            resetBtn.addEventListener('click', () => {
                setAccountSearchQuery('', { syncInput: true });
                $('input-account-search')?.focus();
            });

            wrap.append(msg, resetBtn);
            td.appendChild(wrap);
            tr.appendChild(td);
            tbody.appendChild(tr);
        }
    } else if (existingNoMatch) {
        existingNoMatch.remove();
    }

    renderAccountsPagination({
        totalCount: list.length,
        matchedCount,
        page: currentPage,
        pageSize,
        totalPages,
        startIdx,
        endIdx,
        hasQuery: Boolean(query),
    });
}

function setAccountSearchQuery(rawValue, { syncInput = false } = {}) {
    const value = String(rawValue || '');
    appState.accountSearchQuery = value;
    appState.accountPage = 1;

    const input = $('input-account-search');
    if (syncInput && input && input.value !== value) {
        input.value = value;
    }

    const clearBtn = $('btn-clear-account-search');
    if (clearBtn) {
        clearBtn.classList.toggle('hidden', value.length === 0);
    }

    if (appState.snapshot) {
        applyAccountFilter(appState.snapshot.accounts || []);
    }
}

function renderAccounts(accounts) {
    const tbody = $('accounts-tbody');

    const isInitialLoad = appState.knownAccountIds === null;
    if (isInitialLoad) {
        appState.knownAccountIds = new Set(accounts.map(a => a.id));
    }

    if (accounts.length === 0) {
        appState.knownAccountIds = new Set();
        tbody.innerHTML = '';
        const tr = document.createElement('tr');
        tr.className = 'empty-row';
        const td = document.createElement('td');
        td.colSpan = 8;
        td.className = 'empty-cell';
        td.textContent = 'No accounts configured yet. Add a token above to begin.';
        tr.appendChild(td);
        tbody.appendChild(tr);
        applyAccountFilter(accounts);
        return;
    }

    const emptyRow = tbody.querySelector('.empty-row');
    if (emptyRow) emptyRow.remove();

    const existingRows = new Map();
    for (const row of tbody.querySelectorAll('tr[data-account-id]')) {
        existingRows.set(Number(row.dataset.accountId), row);
    }

    const currentIds = new Set(accounts.map(a => a.id));
    for (const [id, row] of existingRows) {
        if (!currentIds.has(id)) {
            row.remove();
            existingRows.delete(id);
            appState.knownAccountIds.delete(id);
        }
    }

    let newRowsAdded = 0;
    for (const acc of accounts) {
        if (!existingRows.has(acc.id)) newRowsAdded++;
    }
    const animateNewRows = !isInitialLoad && newRowsAdded <= 25;

    for (const acc of accounts) {
        let tr = existingRows.get(acc.id);
        const isNewRow = !tr;

        if (!tr) {
            tr = document.createElement('tr');
            tr.dataset.accountId = String(acc.id);
            if (animateNewRows && !appState.knownAccountIds.has(acc.id)) {
                tr.classList.add('row-enter');
                tr.addEventListener('animationend', () => tr.classList.remove('row-enter'), { once: true });
            }
            appState.knownAccountIds.add(acc.id);

            const tdId = document.createElement('td');
            tdId.className = 'mono muted-text col-id';
            tdId.dataset.label = 'ID';

            const tdAcc = document.createElement('td');
            tdAcc.className = 'col-acc';
            const cellWrap = document.createElement('div');
            cellWrap.className = 'account-cell';

            const avatarWrap = document.createElement('div');
            avatarWrap.className = 'account-avatar-wrap';
            const avatarImg = document.createElement('img');
            avatarImg.className = 'account-avatar hidden';
            avatarImg.alt = '';
            avatarImg.loading = 'lazy';
            avatarImg.referrerPolicy = 'no-referrer';
            const avatarFallback = document.createElement('span');
            avatarFallback.className = 'account-avatar-fallback';
            avatarImg.addEventListener('error', () => {
                avatarImg.classList.add('hidden');
                avatarFallback.classList.remove('hidden');
            });
            avatarWrap.append(avatarImg, avatarFallback);

            const infoDiv = document.createElement('div');
            infoDiv.className = 'account-info';
            const nameDiv = document.createElement('div');
            nameDiv.className = 'account-name';
            const errDiv = document.createElement('div');
            errDiv.className = 'account-sub hidden';
            infoDiv.append(nameDiv, errDiv);

            cellWrap.append(avatarWrap, infoDiv);
            tdAcc.appendChild(cellWrap);

            const tdTok = document.createElement('td');
            tdTok.className = 'mono muted-text col-tok';
            tdTok.dataset.label = 'Token';

            const tdStatus = document.createElement('td');
            tdStatus.className = 'col-status';
            const pill = document.createElement('span');
            const dot = document.createElement('span');
            dot.className = 'status-dot';
            const label = document.createElement('span');
            label.className = 'status-label';
            pill.append(dot, label);
            tdStatus.appendChild(pill);

            const tdMsgs = document.createElement('td');
            tdMsgs.className = 'mono col-msgs';
            tdMsgs.dataset.label = 'Messages';

            const tdCh = document.createElement('td');
            tdCh.className = 'mono muted-text col-ch';
            tdCh.dataset.label = 'Last Channel';

            const tdTime = document.createElement('td');
            tdTime.className = 'mono muted-text col-time';
            tdTime.dataset.label = 'Last Activity';

            const tdActions = document.createElement('td');
            tdActions.className = 'col-actions text-right';
            const actionsWrap = document.createElement('div');
            actionsWrap.className = 'row-actions';

            const btnReplace = document.createElement('button');
            btnReplace.type = 'button';
            btnReplace.className = 'btn btn-secondary btn-xs';
            btnReplace.textContent = 'Replace';
            btnReplace.addEventListener('click', () => {
                const latest = appState.snapshot?.accounts?.find(a => a.id === acc.id) || acc;
                openReplaceModal(latest);
            });

            const btnDelete = document.createElement('button');
            btnDelete.type = 'button';
            btnDelete.className = 'btn btn-danger btn-xs';
            btnDelete.textContent = 'Remove';
            btnDelete.addEventListener('click', () => {
                openConfirmModal(
                    'Remove Account',
                    STRINGS.messages.confirmDeleteToken,
                    async () => {
                        await apiFetch(`/api/tokens/${acc.id}`, { method: 'DELETE' });
                        showToast(STRINGS.messages.tokenRemoved, 'success');
                    },
                );
            });

            actionsWrap.append(btnReplace, btnDelete);
            tdActions.appendChild(actionsWrap);

            tr.append(tdId, tdAcc, tdTok, tdStatus, tdMsgs, tdCh, tdTime, tdActions);
        }

        // Update cell values in place (zero flicker on 1s SSE ticks)
        tr.querySelector('.col-id').textContent = `#${acc.id}`;
        tr.querySelector('.account-name').textContent = acc.username || 'Not connected yet';

        const avatarImg = tr.querySelector('.account-avatar');
        const avatarFallback = tr.querySelector('.account-avatar-fallback');
        avatarFallback.textContent = getAccountInitial(acc.username);
        const safeAvatar = isSafeDiscordAvatarUrl(acc.avatarUrl) ? acc.avatarUrl : '';
        if (safeAvatar) {
            if (avatarImg.dataset.src !== safeAvatar) {
                avatarImg.dataset.src = safeAvatar;
                avatarImg.src = safeAvatar;
                avatarImg.classList.remove('hidden');
                avatarFallback.classList.add('hidden');
            }
        } else {
            delete avatarImg.dataset.src;
            avatarImg.removeAttribute('src');
            avatarImg.classList.add('hidden');
            avatarFallback.classList.remove('hidden');
        }

        const errDiv = tr.querySelector('.account-sub');
        if (acc.lastError && acc.status === 'invalid') {
            errDiv.textContent = acc.lastError;
            errDiv.classList.remove('hidden');
        } else {
            errDiv.textContent = '';
            errDiv.classList.add('hidden');
        }

        tr.querySelector('.col-tok').textContent = acc.maskedToken || '••••••••';

        const statusKey = acc.status || 'idle';
        const pill = tr.querySelector('.col-status .status-pill') || tr.querySelector('.col-status span');
        pill.className = `status-pill status-${statusKey}`;
        pill.querySelector('.status-label').textContent = STRINGS.accountStatusLabels[statusKey] || statusKey;

        tr.querySelector('.col-msgs').textContent = formatNumber(acc.messageCount);
        tr.querySelector('.col-ch').textContent = acc.lastChannelId || '—';
        tr.querySelector('.col-time').textContent = formatTimestamp(acc.lastMessageTime);

        if (isNewRow) {
            existingRows.set(acc.id, tr);
        }
    }

    if (newRowsAdded > 0) {
        let nextAnchor = $('accounts-no-match-row') || null;
        for (let i = accounts.length - 1; i >= 0; i--) {
            const row = existingRows.get(accounts[i].id);
            if (!row) continue;
            if (!row.isConnected) {
                tbody.insertBefore(row, nextAnchor);
            }
            nextAnchor = row;
        }
    }

    applyAccountFilter(accounts);
}

function renderConfig(config) {
    const intervalInput = $('input-interval');
    if (document.activeElement !== intervalInput) {
        intervalInput.value = config.interval ?? 60;
    }

    const listEl = $('channels-list');
    const channels = config.channels || [];
    const nextKey = channels.join(',');

    if (appState.knownChannels !== null && appState.knownChannels.key === nextKey) {
        return;
    }

    const prevSet = appState.knownChannels ? appState.knownChannels.set : null;
    appState.knownChannels = { key: nextKey, set: new Set(channels) };

    listEl.innerHTML = '';

    if (channels.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No channels configured yet.';
        listEl.appendChild(empty);
        return;
    }

    for (const chId of channels) {
        const row = document.createElement('div');
        row.className = 'channel-row';
        if (prevSet !== null && !prevSet.has(chId)) {
            row.classList.add('row-enter');
        }

        const idSpan = document.createElement('span');
        idSpan.className = 'channel-id';
        idSpan.textContent = chId;

        const btnRemove = document.createElement('button');
        btnRemove.type = 'button';
        btnRemove.className = 'btn btn-danger btn-xs';
        btnRemove.textContent = 'Remove';
        btnRemove.addEventListener('click', () => {
            openConfirmModal(
                'Remove Channel',
                STRINGS.messages.confirmDeleteChannel,
                async () => {
                    await apiFetch(`/api/channels/${encodeURIComponent(chId)}`, { method: 'DELETE' });
                    showToast(STRINGS.messages.channelRemoved, 'success');
                },
            );
        });

        row.append(idSpan, btnRemove);
        listEl.appendChild(row);
    }
}

function renderSettings(panel) {
    const passwordEnabled = Boolean(panel.passwordEnabled);

    const badge = $('settings-password-badge');
    badge.className = `status-pill ${passwordEnabled ? 'status-active' : 'status-idle'}`;
    $('settings-password-badge-text').textContent = passwordEnabled ? 'Enabled' : 'Disabled';

    $('field-current-password').classList.toggle('hidden', !passwordEnabled);
    $('input-current-password').required = passwordEnabled;
    $('label-new-password').textContent = passwordEnabled ? 'New Password' : 'Password';
    $('btn-save-password').textContent = passwordEnabled ? 'Update Password' : 'Enable Password';
    $('btn-disable-password').classList.toggle('hidden', !passwordEnabled);

    const portInput = $('input-port');
    if (document.activeElement !== portInput) {
        portInput.value = panel.port ?? 3000;
    }
    $('port-effective-hint').textContent = `Currently listening on port ${panel.effectivePort ?? 3000}`;

    const restartNotice = $('port-restart-notice');
    restartNotice.classList.toggle('hidden', !panel.portRestartRequired);
    if (panel.portRestartRequired) {
        $('port-restart-text').textContent =
            `Saved port is ${panel.port}, but the server is still running on port ${panel.effectivePort}. Restart the application to apply.`;
    }
}

const DISCORD_TOKEN_EXACT_RE = /^(?:mfa\.[A-Za-z0-9_-]{20,}|[A-Za-z0-9_=-]{20,32}\.[A-Za-z0-9_-]{5,10}\.[A-Za-z0-9_-]{24,})$/;
const MAX_TOKEN_LENGTH = 512;

function extractDiscordTokenClient(rawInput) {
    if (typeof rawInput !== 'string') return null;
    let trimmed = rawInput.trim();
    if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
        trimmed = trimmed.slice(1, -1).trim();
    }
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

function parseBulkPreview(rawText) {
    const lines = String(rawText || '').split(/\r?\n/);
    const seen = new Set();
    let totalLines = 0;
    let uniqueValid = 0;
    let intraDuplicates = 0;
    let invalidLines = 0;

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        totalLines++;

        const token = extractDiscordTokenClient(trimmed);
        if (!token) {
            invalidLines++;
            continue;
        }
        if (seen.has(token)) {
            intraDuplicates++;
            continue;
        }
        seen.add(token);
        uniqueValid++;
    }

    return { totalLines, uniqueValid, intraDuplicates, invalidLines };
}

function updateBulkPreview() {
    const textarea = $('input-bulk-tokens');
    const countEl = $('bulk-preview-count');
    const btnAdd = $('btn-add-bulk');
    const btnClear = $('btn-clear-bulk');
    const raw = textarea.value;
    const stats = parseBulkPreview(raw);

    btnClear.classList.toggle('hidden', raw.length === 0);
    countEl.classList.remove('bulk-count-error');

    if (stats.totalLines === 0) {
        countEl.textContent = '0 tokens detected';
        btnAdd.textContent = 'Add Tokens';
        btnAdd.disabled = true;
        return;
    }

    if (stats.totalLines > 500) {
        countEl.textContent = `${stats.totalLines} lines detected (max 500 per batch)`;
        countEl.classList.add('bulk-count-error');
        btnAdd.textContent = 'Add Tokens';
        btnAdd.disabled = true;
        return;
    }

    const notes = [];
    if (stats.intraDuplicates > 0) notes.push(`${stats.intraDuplicates} duplicate`);
    if (stats.invalidLines > 0) notes.push(`${stats.invalidLines} invalid`);
    const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';

    countEl.textContent = `${stats.uniqueValid} valid token${stats.uniqueValid === 1 ? '' : 's'}${suffix}`;
    btnAdd.textContent = stats.uniqueValid > 0
        ? `Add ${stats.uniqueValid} Token${stats.uniqueValid === 1 ? '' : 's'}`
        : 'Import Summary';
    btnAdd.disabled = false;
}

let bulkReportHideTimer = null;

function renderBulkImportReport(res) {
    const reportEl = $('bulk-import-report');
    if (bulkReportHideTimer) {
        clearTimeout(bulkReportHideTimer);
        bulkReportHideTimer = null;
    }
    reportEl.classList.remove('bulk-report-leaving');

    const total = Number(res.totalProcessed) || (res.addedCount + res.duplicateCount + res.invalidCount);
    $('bulk-report-total').textContent = `${total} processed`;
    $('bulk-report-added').textContent = `Added: ${res.addedCount}`;
    $('bulk-report-duplicates').textContent = `Duplicates: ${res.duplicateCount}`;
    $('bulk-report-invalid').textContent = `Invalid: ${res.invalidCount}`;

    const errList = $('bulk-report-errors');
    errList.innerHTML = '';
    const invalidItems = Array.isArray(res.invalid) ? res.invalid : [];
    if (invalidItems.length > 0) {
        for (const item of invalidItems.slice(0, 10)) {
            const li = document.createElement('li');
            li.textContent = `Line ${item.line}: ${item.reason}`;
            errList.appendChild(li);
        }
        if (invalidItems.length > 10) {
            const li = document.createElement('li');
            li.textContent = `...and ${invalidItems.length - 10} more rejected line(s)`;
            errList.appendChild(li);
        }
        errList.classList.remove('hidden');
    } else {
        errList.classList.add('hidden');
    }

    reportEl.classList.remove('hidden');
}

function hideBulkImportReport(animate = false) {
    const reportEl = $('bulk-import-report');
    if (!reportEl) return;

    if (bulkReportHideTimer) {
        clearTimeout(bulkReportHideTimer);
        bulkReportHideTimer = null;
    }

    if (!animate || reportEl.classList.contains('hidden')) {
        reportEl.classList.remove('bulk-report-leaving');
        reportEl.classList.add('hidden');
        return;
    }

    reportEl.classList.add('bulk-report-leaving');
    bulkReportHideTimer = setTimeout(() => {
        bulkReportHideTimer = null;
        reportEl.classList.remove('bulk-report-leaving');
        reportEl.classList.add('hidden');
    }, 150);
}

function setTokenEntryMode(mode) {
    const isBulk = mode === 'bulk';
    $('btn-mode-single').classList.toggle('active', !isBulk);
    $('btn-mode-single').setAttribute('aria-selected', String(!isBulk));
    $('btn-mode-bulk').classList.toggle('active', isBulk);
    $('btn-mode-bulk').setAttribute('aria-selected', String(isBulk));

    $('form-add-token').classList.toggle('hidden', isBulk);
    $('form-bulk-token').classList.toggle('hidden', !isBulk);
    requestAnimationFrame(() => updateModeThumb(false));

    if (isBulk) {
        updateBulkPreview();
    } else {
        hideBulkImportReport(false);
    }
}

function openReplaceModal(account) {
    appState.replaceTargetId = account.id;
    $('modal-replace-subtitle').textContent =
        `Replace token for #${account.id}${account.username ? ` (${account.username})` : ''}.`;
    const input = $('input-replace-token');
    input.value = '';
    setSecretVisibility(input, false);
    $('replace-error').classList.add('hidden');
    $('modal-replace').classList.remove('hidden');
    input.focus();
}

function closeReplaceModal() {
    appState.replaceTargetId = null;
    setSecretVisibility($('input-replace-token'), false);
    $('modal-replace').classList.add('hidden');
}

function openConfirmModal(title, message, onConfirm) {
    $('modal-confirm-title').textContent = title;
    $('modal-confirm-message').textContent = message;
    appState.confirmCallback = onConfirm;
    $('modal-confirm').classList.remove('hidden');
}

function closeConfirmModal() {
    appState.confirmCallback = null;
    $('modal-confirm').classList.add('hidden');
}

async function refreshAuthAndRoute() {
    const authStatus = await apiFetch('/api/auth/status');
    appState.auth = authStatus;

    if (!authStatus.setupCompleted) {
        disconnectSSE();
        showView('view-setup');
        return;
    }

    if (authStatus.passwordEnabled && !authStatus.authenticated) {
        disconnectSSE();
        showView('view-login');
        return;
    }

    showView('view-app');
    const snapshot = await apiFetch('/api/state');
    appState.snapshot = snapshot;
    renderSnapshot(snapshot);
    connectSSE();
}

function clearPasswordSettingsInputs() {
    for (const id of ['input-current-password', 'input-new-password', 'input-confirm-password']) {
        const input = $(id);
        if (!input) continue;
        input.value = '';
        setSecretVisibility(input, false);
    }
}

function bindEvents() {
    document.querySelectorAll('.theme-btn').forEach(btn => {
        btn.addEventListener('click', () => switchThemeAnimated(btn.dataset.themeChoice, btn));
    });

    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
    });

    $('btn-goto-accounts').addEventListener('click', () => setActiveTab('accounts'));

    $('setup-enable-password').addEventListener('change', (e) => {
        const enabled = e.target.checked;
        $('setup-password-fields').classList.toggle('hidden', !enabled);
        $('setup-no-pass-warning').classList.toggle('hidden', enabled);
        $('setup-password').required = enabled;
        $('setup-password-confirm').required = enabled;
    });

    $('form-setup').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = $('setup-error');
        errBox.classList.add('hidden');

        const setupKey = $('setup-key').value.trim();
        const enablePassword = $('setup-enable-password').checked;
        const password = $('setup-password').value;
        const confirm = $('setup-password-confirm').value;

        if (enablePassword && password !== confirm) {
            errBox.textContent = STRINGS.messages.setupPasswordsMismatch;
            errBox.classList.remove('hidden');
            return;
        }

        const btn = $('btn-setup-submit');
        btn.disabled = true;
        try {
            await apiFetch('/api/auth/setup', {
                method: 'POST',
                body: { setupKey, enablePassword, password: enablePassword ? password : '' },
            });
            setSecretVisibility($('setup-password'), false);
            setSecretVisibility($('setup-password-confirm'), false);
            showToast(STRINGS.messages.setupSuccess, 'success');
            await refreshAuthAndRoute();
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        } finally {
            btn.disabled = false;
        }
    });

    $('form-login').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = $('login-error');
        errBox.classList.add('hidden');

        const btn = $('btn-login-submit');
        btn.disabled = true;
        try {
            await apiFetch('/api/auth/login', {
                method: 'POST',
                body: { password: $('login-password').value },
            });
            $('login-password').value = '';
            setSecretVisibility($('login-password'), false);
            showToast(STRINGS.messages.loginSuccess, 'success');
            await refreshAuthAndRoute();
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        } finally {
            btn.disabled = false;
        }
    });

    $('btn-logout').addEventListener('click', async () => {
        try {
            await apiFetch('/api/auth/logout', { method: 'POST' });
            disconnectSSE();
            showToast(STRINGS.messages.loggedOut, 'info');
            await refreshAuthAndRoute();
        } catch (err) {
            showToast(err.message, 'error');
        }
    });

    $('btn-start').addEventListener('click', async () => {
        $('btn-start').disabled = true;
        try {
            await apiFetch('/api/bot/start', { method: 'POST' });
            showToast(STRINGS.messages.engineStarted, 'success');
        } catch (err) {
            showToast(err.message, 'error');
            $('btn-start').disabled = false;
        }
    });

    $('btn-pause').addEventListener('click', async () => {
        try {
            await apiFetch('/api/bot/pause', { method: 'POST' });
            showToast(STRINGS.messages.enginePaused, 'info');
        } catch (err) {
            showToast(err.message, 'error');
        }
    });

    $('btn-resume').addEventListener('click', async () => {
        try {
            await apiFetch('/api/bot/resume', { method: 'POST' });
            showToast(STRINGS.messages.engineResumed, 'success');
        } catch (err) {
            showToast(err.message, 'error');
        }
    });

    $('btn-stop').addEventListener('click', async () => {
        $('btn-stop').disabled = true;
        try {
            await apiFetch('/api/bot/stop', { method: 'POST' });
            showToast(STRINGS.messages.engineStopped, 'info');
        } catch (err) {
            showToast(err.message, 'error');
            $('btn-stop').disabled = false;
        }
    });

    $('btn-mode-single').addEventListener('click', () => setTokenEntryMode('single'));
    $('btn-mode-bulk').addEventListener('click', () => setTokenEntryMode('bulk'));

    $('input-new-token').addEventListener('paste', (e) => {
        const pasted = e.clipboardData?.getData('text') || '';
        if (/[\r\n]/.test(pasted)) {
            e.preventDefault();
            setTokenEntryMode('bulk');
            const bulkInput = $('input-bulk-tokens');
            bulkInput.value = pasted.trim();
            updateBulkPreview();
            bulkInput.focus();
            showToast('Switched to Bulk mode for multi-line paste.', 'info');
        }
    });

    $('input-bulk-tokens').addEventListener('input', updateBulkPreview);

    $('btn-clear-bulk').addEventListener('click', () => {
        $('input-bulk-tokens').value = '';
        updateBulkPreview();
        hideBulkImportReport(true);
        $('input-bulk-tokens').focus();
    });

    $('btn-close-bulk-report').addEventListener('click', () => hideBulkImportReport(true));

    $('btn-import-txt').addEventListener('click', () => {
        $('input-bulk-file').click();
    });

    $('input-account-search').addEventListener('input', (e) => {
        setAccountSearchQuery(e.target.value);
    });
    $('input-account-search').addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && e.target.value.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            setAccountSearchQuery('', { syncInput: true });
        }
    });
    $('btn-clear-account-search').addEventListener('click', () => {
        setAccountSearchQuery('', { syncInput: true });
        $('input-account-search').focus();
    });

    $('btn-page-prev').addEventListener('click', () => setAccountPage(appState.accountPage - 1));
    $('btn-page-next').addEventListener('click', () => setAccountPage(appState.accountPage + 1));
    document.querySelectorAll('.page-size-btn').forEach(btn => {
        btn.addEventListener('click', () => setAccountPageSize(btn.dataset.pageSize));
    });

    $('input-bulk-file').addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 512 * 1024) {
            showToast('Selected file is too large (max 512 KB).', 'error');
            e.target.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const text = typeof reader.result === 'string' ? reader.result : '';
            const bulkInput = $('input-bulk-tokens');
            bulkInput.value = bulkInput.value.trim()
                ? `${bulkInput.value.trim()}\n${text}`
                : text;
            updateBulkPreview();
            showToast(`Loaded ${file.name}.`, 'info');
        };
        reader.onerror = () => showToast('Failed to read selected file.', 'error');
        reader.readAsText(file);
        e.target.value = '';
    });

    $('form-add-token').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = $('input-new-token');
        const btn = $('btn-add-token');
        btn.disabled = true;
        try {
            await apiFetch('/api/tokens', {
                method: 'POST',
                body: { token: input.value },
            });
            input.value = '';
            setSecretVisibility(input, false);
            showToast(STRINGS.messages.tokenAdded, 'success');
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });

    $('form-bulk-token').addEventListener('submit', async (e) => {
        e.preventDefault();
        const textarea = $('input-bulk-tokens');
        const btn = $('btn-add-bulk');
        btn.disabled = true;
        btn.textContent = 'Adding...';
        try {
            const res = await apiFetch('/api/tokens/bulk', {
                method: 'POST',
                body: { rawText: textarea.value },
            });
            textarea.value = '';
            updateBulkPreview();
            renderBulkImportReport(res);

            const notAdded = (res.duplicateCount || 0) + (res.invalidCount || 0);
            const summary = notAdded > 0
                ? `Added ${res.addedCount}, skipped ${notAdded} (${res.duplicateCount} duplicate, ${res.invalidCount} invalid).`
                : `Added ${res.addedCount} token${res.addedCount === 1 ? '' : 's'}.`;
            showToast(summary, res.addedCount > 0 ? 'success' : 'info');
        } catch (err) {
            showToast(err.message, 'error');
            updateBulkPreview();
        }
    });

    $('btn-close-replace-modal').addEventListener('click', closeReplaceModal);
    $('btn-cancel-replace').addEventListener('click', closeReplaceModal);
    $('form-replace-token').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!appState.replaceTargetId) return;
        const errBox = $('replace-error');
        errBox.classList.add('hidden');
        const btn = $('btn-confirm-replace');
        btn.disabled = true;
        try {
            await apiFetch(`/api/tokens/${appState.replaceTargetId}`, {
                method: 'PUT',
                body: { token: $('input-replace-token').value },
            });
            closeReplaceModal();
            showToast(STRINGS.messages.tokenReplaced, 'success');
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        } finally {
            btn.disabled = false;
        }
    });

    $('btn-close-confirm-modal').addEventListener('click', closeConfirmModal);
    $('btn-cancel-confirm').addEventListener('click', closeConfirmModal);
    $('btn-accept-confirm').addEventListener('click', async () => {
        const cb = appState.confirmCallback;
        if (!cb) return;
        const btn = $('btn-accept-confirm');
        btn.disabled = true;
        try {
            await cb();
            closeConfirmModal();
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });

    $('form-interval').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('btn-save-interval');
        btn.disabled = true;
        try {
            await apiFetch('/api/config', {
                method: 'PUT',
                body: { interval: Number($('input-interval').value) },
            });
            showToast(STRINGS.messages.intervalSaved, 'success');
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });

    $('form-add-channel').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = $('input-new-channel');
        const btn = $('btn-add-channel');
        btn.disabled = true;
        try {
            await apiFetch('/api/channels', {
                method: 'POST',
                body: { channelId: input.value.trim() },
            });
            input.value = '';
            showToast(STRINGS.messages.channelAdded, 'success');
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });

    $('form-password').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = $('password-error');
        errBox.classList.add('hidden');

        const passwordEnabled = Boolean(appState.snapshot?.panel?.passwordEnabled);
        const currentPassword = $('input-current-password').value;
        const newPassword = $('input-new-password').value;
        const confirm = $('input-confirm-password').value;

        if (!newPassword || newPassword.length < 8) {
            errBox.textContent = 'Password must be at least 8 characters long.';
            errBox.classList.remove('hidden');
            return;
        }

        if (newPassword !== confirm) {
            errBox.textContent = STRINGS.messages.setupPasswordsMismatch;
            errBox.classList.remove('hidden');
            return;
        }

        const btn = $('btn-save-password');
        btn.disabled = true;
        try {
            await apiFetch('/api/settings/password', {
                method: 'PUT',
                body: { currentPassword, newPassword },
            });
            clearPasswordSettingsInputs();
            showToast(
                passwordEnabled ? STRINGS.messages.passwordUpdated : STRINGS.messages.passwordEnabled,
                'success',
            );
            await refreshAuthAndRoute();
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        } finally {
            btn.disabled = false;
        }
    });

    $('btn-disable-password').addEventListener('click', () => {
        const errBox = $('password-error');
        errBox.classList.add('hidden');
        const currentPassword = $('input-current-password').value;
        if (!currentPassword) {
            errBox.textContent = 'Enter your current password to disable protection.';
            errBox.classList.remove('hidden');
            $('input-current-password').focus();
            return;
        }

        openConfirmModal(
            'Disable Password Protection',
            STRINGS.messages.confirmDisablePassword,
            async () => {
                await apiFetch('/api/settings/password', {
                    method: 'PUT',
                    body: { currentPassword, disable: true },
                });
                clearPasswordSettingsInputs();
                showToast(STRINGS.messages.passwordDisabled, 'info');
                await refreshAuthAndRoute();
            },
        );
    });

    $('form-port').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('btn-save-port');
        btn.disabled = true;
        try {
            await apiFetch('/api/settings/port', {
                method: 'PUT',
                body: { port: Number($('input-port').value) },
            });
            showToast(STRINGS.messages.portSaved, 'success');
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });

    $('modal-replace').addEventListener('click', (e) => {
        if (e.target === $('modal-replace')) closeReplaceModal();
    });
    $('modal-confirm').addEventListener('click', (e) => {
        if (e.target === $('modal-confirm')) closeConfirmModal();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeReplaceModal();
            closeConfirmModal();
        }
    });

    window.addEventListener('resize', () => {
        updateTabIndicator(true);
        updateModeThumb(true);
        updatePageSizeThumb(true);
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    initTheme();
    initSecretToggles();
    initAccountPagination();
    bindEvents();
    setActiveTab('overview');
    try {
        await refreshAuthAndRoute();
    } catch (err) {
        showToast(err.message || 'Failed to initialize panel.', 'error');
    }
});
