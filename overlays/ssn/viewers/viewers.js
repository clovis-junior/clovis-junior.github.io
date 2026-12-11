(() => {
    'use strict';

    // DOM
    const container = document.getElementById('platform_container');
    const template = document.getElementById('platform-template');

    if (!container || !template) {
        console.error('[VIEWS][ERROR] Elementos obrigatórios não encontrados.');
        return;
    }

    // URL params: nomes são comparados sem diferenciar maiúsculas/minúsculas.
    const urlParams = new URLSearchParams(window.location.search);
    const getParam = name => {
        for (const [key, value] of urlParams) {
            if (key.toLowerCase() === name.toLowerCase()) return value;
        }
        return null;
    };
    const hasParam = name => [...urlParams.keys()].some(key => key.toLowerCase() === name.toLowerCase());

    // Logging
    const DEBUG = hasParam('debug');
    const LOG_PREFIX = '[VIEWS]';
    const log = (...args) => console.log(LOG_PREFIX, ...args);
    const debug = (...args) => { if (DEBUG) console.debug(`${LOG_PREFIX}[DEBUG]`, ...args); };
    const success = (...args) => console.log(`${LOG_PREFIX}[OK]`, ...args);
    const warn = (...args) => console.warn(`${LOG_PREFIX}[WARN]`, ...args);
    const error = (...args) => console.error(`${LOG_PREFIX}[ERROR]`, ...args);

    // Configuração
    const CONFIG = {
        session: getParam('session') || '',
        password: getParam('password') || 'false',
        lanOnly: hasParam('lanonly'),
        hideTotal: hasParam('hidetotal'),
        debug: DEBUG,
        hasServerMode: ['server', 'server2', 'server3'].some(hasParam)
    };

    // ICON CONFIGURATION
    const ICONS_URL = '/icons.svg';

    const AVAILABLE_ICONS = new Set([
        'total',
        'discord',
        'facebook',
        'instagram',
        'kick',
        'rumble',
        'tiktok',
        'twitch',
        'x',
        'youtube',
        'youtube-shorts'
    ]);

    const ICON_VIEWBOX = '0 0 32 32';

    // STATE
    const configuredPlatforms = [];
    const configuredPlatformSet = new Set();

    const registeredPlatforms = [];
    const registeredPlatformSet = new Set();

    const viewerCounts = Object.create(null);

    const entries = new Map();
    const elements = new Map();

    const counterAnimations = new WeakMap();
    const sockets = [];

    let iframe = null;
    let sequence = 0;
    let renderedOrder = '';

    // ANIMATION SETTINGS

    const ANIMATION_CONFIG = {
        interval: 25,
        factor: 0.25,
        threshold: 2,
        popDuration: 400
    };

    // HELPERS

    function isPlainObject(value) {
        return Object.prototype.toString.call(value) === '[object Object]';
    }

    function parseNumber(value) {
        if (typeof value === 'number' && Number.isFinite(value)) {
            return Math.max(0, Math.floor(value));
        }

        if (typeof value !== 'string') return null;

        const cleaned = value.replace(/[^0-9.-]/g, '');

        if (!cleaned) return null;

        const parsed = Number(cleaned);

        return Number.isFinite(parsed)
            ? Math.max(0, Math.floor(parsed))
            : null;
    }

    function formatNumberShort(value, precision = 1) {
        const number = Number(value);

        if (!Number.isFinite(number)) return '0';
        if (number < 1000) return number.toString();

        const suffixes = ['K', 'M', 'B', 'T'];

        const suffixIndex = Math.min(
            Math.floor(Math.log10(number) / 3) - 1,
            suffixes.length - 1
        );

        const divisor = 1000 ** (suffixIndex + 1);
        const shortValue = number / divisor;

        return `${parseFloat(shortValue.toFixed(precision))}${suffixes[suffixIndex]}`;
    }

    function normalizeEventName(eventName) {
        if (typeof eventName !== 'string') return '';

        return eventName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_+|_+$/g, '');
    }

    // PLATFORM NORMALIZATION
    function normalizePlatformName(platform) {
        if (platform === null || platform === undefined) return '';

        const original = String(platform);
        const normalized = original.toLowerCase().trim();

        if (!normalized) return '';

        // Shorts deve ser identificado antes do YouTube.
        if (
            normalized.includes('youtube shorts') ||
            normalized.includes('youtube-shorts') ||
            normalized.includes('youtube_shorts') ||
            normalized === 'shorts'
        ) {
            return 'youtube-shorts';
        }

        if (normalized.includes('youtube') || normalized === 'yt') {
            return 'youtube';
        }

        if (normalized.includes('twitch')) return 'twitch';

        if (
            normalized === 'kick' ||
            normalized.includes('kick.com') ||
            normalized.includes('kick streaming')
        ) {
            return 'kick';
        }

        if (
            normalized.includes('facebook') ||
            normalized === 'fb'
        ) {
            return 'facebook';
        }

        if (normalized.includes('instagram')) return 'instagram';

        if (
            normalized.includes('tiktok') ||
            normalized.includes('tik_tok')
        ) {
            return 'tiktok';
        }

        if (normalized.includes('discord')) return 'discord';
        if (normalized.includes('rumble')) return 'rumble';

        if (
            normalized === 'x' ||
            normalized.includes('twitter')
        ) {
            return 'x';
        }

        const fallback = normalized.replace(/[^a-z0-9]/g, '');

        if (fallback && DEBUG) {
            debug('Plataforma não mapeada:', {
                original,
                normalized,
                fallback
            });
        }

        return fallback;
    }

    // PLATFORM REGISTRATION
    function registerPlatform(platform, { configured = false } = {}) {
        const normalized = normalizePlatformName(platform);

        if (!normalized) return false;

        if (configured && !configuredPlatformSet.has(normalized)) {
            configuredPlatformSet.add(normalized);
            configuredPlatforms.push(normalized);
        }

        if (registeredPlatformSet.has(normalized)) return false;

        registeredPlatformSet.add(normalized);
        registeredPlatforms.push(normalized);

        if (viewerCounts[normalized] === undefined) {
            viewerCounts[normalized] = 0;
        }

        log('Nova plataforma registrada:', normalized);
        debug('Plataformas registradas:', [...registeredPlatforms]);

        return true;
    }

    // INITIAL PLATFORMS
    function registerInitialPlatforms() {
        const raw = getParam('platforms');

        if (!raw) {
            debug('Nenhuma plataforma definida por ?platforms.');
            return;
        }

        raw.split(',')
            .map(normalizePlatformName)
            .filter(Boolean)
            .forEach(platform => {
                registerPlatform(platform, { configured: true });
            });

        log('Plataformas configuradas pela URL:', [...configuredPlatforms]);
    }

    // PLATFORM DISCOVERY

    function registerPlatformsFromPayload(data) {
        if (!data) return;

        const eventName = normalizeEventName(data.event);

        if (eventName === 'viewer_update') {
            const platform = data.platform || data.type;

            if (platform) registerPlatform(platform);
            return;
        }

        if (eventName === 'viewer_updates' && isPlainObject(data.meta)) {
            Object.keys(data.meta).forEach(platform => {
                registerPlatform(platform);
            });
        }
    }

    // ENTRY STATE
    function setEntry({ id, platform, value, label, order }) {
        if (!id) return;

        const existing = entries.get(id);

        if (existing) {
            existing.platform = platform;
            existing.value = value;
            existing.label = label;
            existing.order = order;
            return;
        }

        entries.set(id, {
            id,
            platform,
            value,
            label,
            order,
            sequence: ++sequence
        });

        debug('Nova entrada:', id);
    }

    // ICON CREATION
    function createPlatformIcon(iconElement, platform) {
        if (!iconElement) return;

        iconElement.replaceChildren();

        if (!AVAILABLE_ICONS.has(platform)) {
            iconElement.hidden = true;
            return;
        }

        iconElement.hidden = false;

        const svg = document.createElementNS(
            'http://www.w3.org/2000/svg',
            'svg'
        );

        svg.setAttribute('viewBox', ICON_VIEWBOX);
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');

        const use = document.createElementNS(
            'http://www.w3.org/2000/svg',
            'use'
        );

        use.setAttribute('href', `${ICONS_URL}#${platform}`);

        svg.appendChild(use);
        iconElement.appendChild(svg);
    }

    // DOM CREATION
    function createPlatformElement(entry) {
        const fragment = template.content.cloneNode(true);

        const base = fragment.querySelector('.platform');
        const icon = fragment.querySelector('.icon');
        const views = fragment.querySelector('.views');

        if (!base || !views) {
            error('Template inválido. Elementos obrigatórios ausentes.');
            return null;
        }

        base.dataset.id = entry.id;
        base.dataset.platform = entry.platform;
        base.classList.add(entry.platform);

        if (icon) {
            icon.classList.add(entry.platform);
            createPlatformIcon(icon, entry.platform);
        }

        views.dataset.value = String(entry.value);
        views.dataset.displayValue = String(entry.value);
        views.textContent = formatNumberShort(entry.value);

        container.appendChild(base);

        const element = { base, icon, views };

        elements.set(entry.id, element);

        debug('Elemento criado:', entry.id);

        return element;
    }

    // DOM UPDATE
    function updatePlatformElement(entry) {
        const element = elements.get(entry.id);

        if (!element) {
            createPlatformElement(entry);
            return;
        }

        const currentValue = Number(element.views.dataset.value);

        if (currentValue === entry.value) return;

        element.views.dataset.value = String(entry.value);

        animateCounter(element.views, entry.value);
        animateUpdate(element.views);

        debug(
            'Contagem atualizada:',
            entry.platform,
            currentValue,
            '→',
            entry.value
        );
    }

    // NUMBER COUNTER ANIMATION
    function animateCounter(element, target) {
        if (!element) return;

        target = Math.max(0, Math.floor(Number(target) || 0));

        const previousTimer = counterAnimations.get(element);

        if (previousTimer) {
            clearInterval(previousTimer);
        }

        let current = Number(element.dataset.displayValue) || 0;

        if (current === target) {
            element.textContent = formatNumberShort(target);
            element.dataset.displayValue = String(target);
            counterAnimations.delete(element);
            return;
        }

        const timer = setInterval(() => {
            const difference = target - current;

            if (Math.abs(difference) <= ANIMATION_CONFIG.threshold) {
                current = target;

                element.dataset.displayValue = String(target);
                element.textContent = formatNumberShort(target);

                clearInterval(timer);
                counterAnimations.delete(element);
                return;
            }

            current = Math.round(
                current + difference * ANIMATION_CONFIG.factor
            );

            element.dataset.displayValue = String(current);
            element.textContent = formatNumberShort(current);
        }, ANIMATION_CONFIG.interval);

        counterAnimations.set(element, timer);
    }

    // VISUAL UPDATE ANIMATION
    function animateUpdate(element) {
        if (!element) return;

        element.classList.remove('animate-pop');

        void element.offsetWidth;

        element.classList.add('animate-pop');

        clearTimeout(element._animationTimer);

        element._animationTimer = setTimeout(() => {
            element.classList.remove('animate-pop');
            element._animationTimer = null;
        }, ANIMATION_CONFIG.popDuration);
    }

    // RENDER
    function render() {
        const orderedEntries = [...entries.values()].sort((a, b) => {
            if (a.order !== b.order) return a.order - b.order;
            return a.sequence - b.sequence;
        });

        orderedEntries.forEach(updatePlatformElement);

        const nextOrder = orderedEntries.map(entry => entry.id).join('|');

        if (nextOrder === renderedOrder) return;

        renderedOrder = nextOrder;

        orderedEntries.forEach((entry, index) => {
            const element = elements.get(entry.id);

            if (!element?.base) return;

            const current = container.children[index];

            if (current === element.base) return;

            container.insertBefore(element.base, current || null);
        });

        debug('DOM reorganizado:', nextOrder);
    }

    // VIEWER STATE
    function syncViewerEntries() {
        let total = 0;

        if (!CONFIG.hideTotal) {
            setEntry({
                id: 'viewer-total',
                platform: 'total',
                label: 'Total Viewers',
                value: 0,
                order: 0
            });
        }

        registeredPlatforms.forEach((platform, index) => {
            const count = parseNumber(viewerCounts[platform]) ?? 0;

            total += count;

            setEntry({
                id: `viewer-${platform}`,
                platform,
                label: `${platform.toUpperCase()} Viewers`,
                value: count,
                order: index + 1
            });
        });

        if (!CONFIG.hideTotal) {
            const totalEntry = entries.get('viewer-total');

            if (totalEntry) {
                totalEntry.value = total;
            }
        }

        debug('Estado dos viewers:', {
            total,
            platforms: { ...viewerCounts }
        });

        render();
    }

    // SINGLE VIEWER UPDATE
    function processSingleViewerUpdate(data) {
        const platform = normalizePlatformName(
            data.platform || data.type || ''
        );

        const count = parseNumber(data.meta);

        if (!platform) {
            warn('viewer_update recebido sem plataforma:', data);
            return;
        }

        if (count === null) {
            warn('viewer_update recebido com contagem inválida:', data);
            return;
        }

        registerPlatform(platform);

        viewerCounts[platform] = count;

        log('Viewer update:', platform, '=', count);

        syncViewerEntries();
    }

    // VIEWER SNAPSHOT
    function processViewerUpdates(data) {
        if (!isPlainObject(data.meta)) {
            warn('viewer_updates recebido sem meta válido:', data);
            return;
        }

        // O snapshot zera plataformas ausentes sem removê-las.
        registeredPlatforms.forEach(platform => {
            viewerCounts[platform] = 0;
        });

        const snapshot = Object.create(null);

        Object.entries(data.meta).forEach(([rawPlatform, rawValue]) => {
            const platform = normalizePlatformName(rawPlatform);
            const count = parseNumber(rawValue);

            if (!platform) {
                warn('Plataforma inválida em viewer_updates:', rawPlatform);
                return;
            }

            if (count === null) {
                warn('Contagem inválida:', rawPlatform, rawValue);
                return;
            }

            registerPlatform(platform);

            viewerCounts[platform] = count;
            snapshot[platform] = count;
        });

        log('Viewer snapshot recebido:', snapshot);

        syncViewerEntries();
    }

    // PAYLOAD PROCESSING
    function processPayload(payload) {
        if (!payload || typeof payload !== 'object') {
            warn('Payload ignorado: não é um objeto.', payload);
            return;
        }

        const data = (
            payload.content &&
            typeof payload.content === 'object'
        ) ? payload.content : payload;

        registerPlatformsFromPayload(data);

        const eventName = normalizeEventName(data.event);

        debug('Payload recebido:', {
            event: data.event,
            normalizedEvent: eventName,
            type: data.type,
            platform: data.platform,
            meta: data.meta
        });

        switch (eventName) {
            case 'viewer_update':
                processSingleViewerUpdate(data);
                break;

            case 'viewer_updates':
                processViewerUpdates(data);
                break;

            default:
                debug('Evento ignorado:', eventName || '(sem evento)');
        }
    }

    // INCOMING DATA
    function processIncomingData(raw) {
        if (!raw) return;

        if (raw.dataReceived?.overlayNinja) {
            debug('Payload recebido via dataReceived.overlayNinja.');
            processPayload(raw.dataReceived.overlayNinja);
            return;
        }

        if (raw.overlayNinja) {
            debug('Payload recebido via overlayNinja.');
            processPayload(raw.overlayNinja);
            return;
        }

        if (raw.event) {
            debug('Payload recebido diretamente.');
            processPayload(raw);
            return;
        }

        debug('Mensagem recebida sem payload reconhecido:', raw);
    }

    // IFRAME TRANSPORT

    function connectIframe() {
        if (!CONFIG.session) {
            warn('Nenhuma session definida. Iframe não será conectado.');
            return;
        }

        if (CONFIG.hasServerMode) {
            debug('Modo WebSocket ativo. Iframe desabilitado.');
            return;
        }

        const password = encodeURIComponent(CONFIG.password);
        const lanOnly = CONFIG.lanOnly ? '&lanonly' : '';
        const room = encodeURIComponent(CONFIG.session);

        iframe = document.createElement('iframe');

        iframe.src =
            `https://vdo.socialstream.ninja/?ln` +
            `&salt=vdo.ninja` +
            `&notmobile` +
            `&password=${password}` +
            `${lanOnly}` +
            `&solo` +
            `&view=${room}` +
            `&novideo` +
            `&noaudio` +
            `&label=meta` +
            `&cleanoutput` +
            `&room=${room}`;

        iframe.style.cssText = `
                    width: 0;
                    height: 0;
                    position: fixed;
                    left: -100px;
                    top: -100px;
                    border: 0;
                    pointer-events: none;
                `;

        document.body.appendChild(iframe);

        success('Iframe VDO.Ninja conectado.', {
            session: CONFIG.session
        });
    }

    // WEBSOCKET TRANSPORT
    function connectSocket({ url, roomId, out, inChannel, name }) {
        if (!url || !roomId) {
            warn('WebSocket não iniciado: URL ou room ausente.', {
                url,
                roomId,
                name
            });

            return;
        }

        const connection = {
            name: name || 'websocket',
            url,
            socket: null,
            timer: null,
            attempts: 0,
            closed: false
        };

        sockets.push(connection);

        // Reconexão progressiva com limite de espera.
        function scheduleReconnect() {
            if (connection.closed) return;

            clearTimeout(connection.timer);

            connection.attempts++;

            const delay = Math.min(
                15000,
                500 * (2 ** Math.min(connection.attempts, 5))
            );

            warn(`${connection.name}: reconectando em ${delay}ms.`);

            connection.timer = setTimeout(connect, delay);
        }

        function connect() {
            if (connection.closed) return;

            debug(`${connection.name}: conectando...`, url);

            try {
                connection.socket = new WebSocket(url);
            } catch (err) {
                error(`${connection.name}: falha ao criar WebSocket.`, err);
                scheduleReconnect();
                return;
            }

            connection.socket.onopen = () => {
                if (connection.closed) {
                    connection.socket.close();
                    return;
                }

                connection.attempts = 0;

                const joinMessage = {
                    join: roomId,
                    out,
                    in: inChannel
                };

                debug(`${connection.name}: enviando join.`, joinMessage);

                try {
                    connection.socket.send(JSON.stringify(joinMessage));
                    success(`${connection.name}: WebSocket conectado.`);
                } catch (err) {
                    error(`${connection.name}: falha ao enviar join.`, err);
                    connection.socket.close();
                }
            };

            connection.socket.onmessage = event => {
                if (!event?.data) return;

                let parsed;

                try {
                    parsed = JSON.parse(event.data);
                } catch (err) {
                    error(`${connection.name}: JSON inválido recebido.`, {
                        raw: event.data,
                        error: err
                    });

                    return;
                }

                debug(`${connection.name}: mensagem recebida.`, parsed);

                processIncomingData(parsed);

                if (parsed?.get) {
                    try {
                        connection.socket.send(JSON.stringify({
                            callback: {
                                get: parsed.get,
                                result: true
                            }
                        }));
                    } catch (err) {
                        error(`${connection.name}: falha ao enviar callback.`, err);
                    }
                }
            };

            connection.socket.onerror = event => {
                error(`${connection.name}: erro WebSocket.`, event);
            };

            connection.socket.onclose = event => {
                warn(`${connection.name}: WebSocket fechado.`, {
                    code: event.code,
                    reason: event.reason || '(sem motivo)'
                });

                scheduleReconnect();
            };
        }

        connect();
    }

    // SERVER MODES
    function connectServerModes() {
        if (!CONFIG.session) {
            warn('Nenhuma session definida. WebSocket não será conectado.');
            return;
        }

        const roomId = CONFIG.session.split(',')[0].trim();

        if (!roomId) {
            error('Session inválida.');
            return;
        }

        if (hasParam('server')) {
            const customServer = getParam('server');

            const url = customServer || (
                hasParam('localserver')
                    ? 'ws://127.0.0.1:3000'
                    : 'wss://io.socialstream.ninja/api'
            );

            connectSocket({
                name: 'server',
                url,
                roomId,
                out: 2,
                inChannel: 1
            });
        }

        ['server2', 'server3'].forEach(parameter => {
            if (!hasParam(parameter)) return;

            const customServer = getParam(parameter);
            const url = customServer || 'wss://io.socialstream.ninja/extension';

            connectSocket({
                name: parameter,
                url,
                roomId,
                out: 3,
                inChannel: 4
            });
        });
    }

    // POSTMESSAGE / IFRAME LISTENER

    window.addEventListener('message', event => {
        if (!iframe || event.source !== iframe.contentWindow) return;

        const data = event?.data;

        if (!data) return;

        debug('Mensagem postMessage recebida:', event.origin, data);

        if (data.dataReceived?.overlayNinja || data.overlayNinja) {
            processIncomingData(data);
        }
    });

    // CLEANUP

    window.addEventListener('beforeunload', () => {
        log('Encerrando conexões...');

        sockets.forEach(connection => {
            connection.closed = true;

            clearTimeout(connection.timer);

            if (connection.socket) {
                try {
                    connection.socket.onclose = null;
                    connection.socket.close();
                } catch {
                    // Ignora erros durante o encerramento.
                }
            }
        });

        elements.forEach(element => {
            const timer = counterAnimations.get(element.views);

            if (timer) clearInterval(timer);

            clearTimeout(element.views._animationTimer);
        });
    });

    // DEBUG INFORMATION
    function logConfiguration() {
        console.groupCollapsed(`${LOG_PREFIX} configuração`);

        console.log('URL:', window.location.href);
        console.log('Session:', CONFIG.session || '(não definida)');
        console.log('Password:', CONFIG.password === 'false' ? '(default)' : '(definida)');
        console.log('LAN only:', CONFIG.lanOnly);
        console.log('Hide total:', CONFIG.hideTotal);
        console.log('Server mode:', CONFIG.hasServerMode);
        console.log('Debug:', CONFIG.debug);
        console.log('Initial platforms:', [...configuredPlatforms]);
        console.log('Icons sprite:', ICONS_URL);
        console.log('Icon viewBox:', ICON_VIEWBOX);
        console.log('Available icons:', [...AVAILABLE_ICONS]);

        console.groupEnd();
    }

    // INITIALIZATION
    function initialize() {
        console.group(`${LOG_PREFIX} inicialização`);

        log('Inicializando Views Overlay...');

        logConfiguration();

        registerInitialPlatforms();

        registeredPlatforms.forEach(platform => {
            viewerCounts[platform] = 0;
        });

        syncViewerEntries();

        if (CONFIG.hasServerMode) {
            connectServerModes();
        } else {
            connectIframe();
        }

        success('Overlay inicializado.', {
            session: CONFIG.session,
            platforms: [...registeredPlatforms],
            transport: CONFIG.hasServerMode ? 'websocket' : 'iframe'
        });

        console.groupEnd();
    }

    // START
    initialize()
})()