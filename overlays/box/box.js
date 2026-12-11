(() => {
        'use strict';


        // ================================================
        // CONFIGURATION
        // ================================================

        const CONFIG = (() => {

            const params = new URLSearchParams(
                window.location.search
            );

            const channel = (params.get('channel') || '')
                .trim()
                .replace(/^@/, '')
                .toLowerCase();

            const size = params.get('size') || '600x800';

            const requestedInterval = Number.parseInt(
                params.get('interval'),
                10
            );

            const requestedFit = params.get('fit') || 'cover';

            // --------------------------------------------
            // ANIMATION CONFIGURATION
            // --------------------------------------------

            function getAnimation(name, defaultValue) {

                const value = params.get(name);

                if (value === null) {
                    return defaultValue;
                }

                const animation = value.trim();

                if (animation.toLowerCase() === 'false') {
                    return '';
                }

                if (!animation) {
                    return defaultValue;
                }

                // Accept names with or without the prefix.
                const normalized = animation.replace(
                    /^animate__/,
                    ''
                );

                // Prevent invalid class names.
                if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(normalized)) {
                    return defaultValue;
                }

                return normalized;
            }


            const speeds = {
                slow: 'animate__slow',
                slower: 'animate__slower',
                fast: 'animate__fast',
                faster: 'animate__faster'
            };


            const requestedSpeed = (
                params.get('animationSpeed') || ''
            ).trim().toLowerCase();


            return {

                channel,

                size: /^\d{2,4}x\d{2,4}$/.test(size)
                    ? size
                    : '600x800',

                interval: Math.max(
                    15,
                    Number.isFinite(requestedInterval) &&
                    requestedInterval > 0
                        ? requestedInterval
                        : 180
                ) * 1000,

                fallback: (
                    params.get('fallback') || 'true'
                ).toLowerCase() !== 'false',

                fallbackId: (
                    params.get('fallback_id') || '404_boxart'
                ).trim(),

                fit: [
                    'cover',
                    'contain',
                    'fill',
                    'none',
                    'scale-down'
                ].includes(requestedFit)
                    ? requestedFit
                    : 'cover',

                debug: params.get('debug') === 'true',

                // Animation names.
                animationIn: getAnimation(
                    'animationIn',
                    'fadeIn'
                ),

                animationOut: getAnimation(
                    'animationOut',
                    'fadeOut'
                ),

                // Global animation speed.
                animationSpeed: speeds[requestedSpeed] || ''

            };

        })();


        // ================================================
        // CONSTANTS
        // ================================================

        const CONSTANTS = {

            API_URL:
                'https://decapi.me/twitch/game/',

            INDEX_URL:
                'https://raw.githubusercontent.com/seanquijote/twitch-category-index/main/data/index.json',

            TWITCH_CDN:
                'https://static-cdn.jtvnw.net',

            CACHE_KEY:
                'twitch_boxart_category_index_v1',

            CACHE_TTL:
                24 * 60 * 60 * 1000,

            // Safety timeout in case animationend
            // is not dispatched by the browser.
            ANIMATION_TIMEOUT_PADDING:
                150

        };


        // ================================================
        // ELEMENTS
        // ================================================

        const ELEMENTS = {

            container: document.getElementById(
                'boxart-container'
            ),

            layers: [
                document.getElementById('boxart-a'),
                document.getElementById('boxart-b')
            ]

        };


        // Apply the configured image fitting.
        ELEMENTS.layers.forEach(layer => {
            layer.style.objectFit = CONFIG.fit;
        });


        // ================================================
        // STATE
        // ================================================

        const STATE = {

            // Current image.
            currentIndex: -1,
            currentArtUrl: '',
            pendingArtUrl: '',

            // Current Twitch category.
            currentCategory: '',

            // Category index.
            categoryIndex: null,
            indexPromise: null,

            // Twitch requests.
            requestController: null,
            requestTimer: null,

            // Image management.
            imageVersion: 0,

            // Animation management.
            transitionVersion: 0,
            transition: null,

            // Overlay visibility.
            isDocumentHidden: false

        };


        // ================================================
        // DEBUG
        // ================================================

        function log(message, data = null) {

            if (!CONFIG.debug) return;

            if (data !== null) {
                console.log('[Twitch BoxArt]', message, data);
            } else {
                console.log('[Twitch BoxArt]', message);
            }

        }


        function logError(message, error = null) {

            if (!CONFIG.debug) return;

            console.error(
                '[Twitch BoxArt]',
                message,
                error || ''
            );

        }


        // ================================================
        // VALIDATION
        // ================================================

        function validateConfiguration() {

            if (!CONFIG.channel) {
                logError('Parâmetro channel não informado.');
                return false;
            }

            if (!/^[a-z0-9_]{1,25}$/.test(CONFIG.channel)) {
                logError('Nome do canal inválido.');
                return false;
            }

            if (!CONFIG.fallbackId) {
                logError('Identificador do fallback inválido.');
                return false;
            }

            return true;

        }


        // ================================================
        // CATEGORY NORMALIZATION
        // ================================================

        function normalizeCategory(name) {

            return String(name || '')
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .trim()
                .toLowerCase()
                .replace(/\s+/g, ' ');

        }


        // ================================================
        // CATEGORY INDEX CACHE
        // ================================================

        function getCachedIndex() {

            try {

                const cached = localStorage.getItem(
                    CONSTANTS.CACHE_KEY
                );

                if (!cached) return null;

                const parsed = JSON.parse(cached);

                if (
                    !parsed ||
                    !Array.isArray(parsed.categories) ||
                    !Number.isFinite(parsed.timestamp)
                ) {
                    return null;
                }

                return parsed;

            } catch (error) {

                logError(
                    'Erro ao ler o cache local.',
                    error
                );

                return null;

            }

        }


        function saveCachedIndex(categories) {

            try {

                localStorage.setItem(
                    CONSTANTS.CACHE_KEY,
                    JSON.stringify({
                        timestamp: Date.now(),
                        categories
                    })
                );

                log('Índice de categorias armazenado no cache.');

            } catch (error) {

                // Local cache is optional.
                // The overlay continues working normally.

                logError(
                    'Não foi possível salvar o cache local.',
                    error
                );

            }

        }


        // ================================================
        // BUILD CATEGORY INDEX
        // ================================================

        function buildCategoryIndex(categories) {

            const index = new Map();

            for (const category of categories) {

                if (
                    !category ||
                    !category.name ||
                    !category.box_art_url
                ) {
                    continue;
                }

                const name = normalizeCategory(
                    category.name
                );

                if (!name) continue;

                index.set(
                    name,
                    category.box_art_url
                );

            }

            return index;

        }


        // ================================================
        // LOAD CATEGORY INDEX
        // ================================================

        async function loadCategoryIndex() {

            if (STATE.categoryIndex) {
                return STATE.categoryIndex;
            }

            if (STATE.indexPromise) {
                return STATE.indexPromise;
            }

            STATE.indexPromise = (async () => {

                const cached = getCachedIndex();

                // Use the cached index while valid.
                if (
                    cached &&
                    Date.now() - cached.timestamp <
                    CONSTANTS.CACHE_TTL
                ) {

                    log('Utilizando índice local de categorias.');

                    STATE.categoryIndex = buildCategoryIndex(
                        cached.categories
                    );

                    return STATE.categoryIndex;

                }

                try {

                    log('Atualizando índice de categorias.');

                    const response = await fetch(
                        CONSTANTS.INDEX_URL,
                        {
                            method: 'GET',
                            cache: 'force-cache'
                        }
                    );

                    if (!response.ok) {
                        throw new Error(
                            `HTTP ${response.status}`
                        );
                    }

                    const data = await response.json();

                    if (!Array.isArray(data.categories)) {
                        throw new Error(
                            'Índice de categorias inválido.'
                        );
                    }

                    saveCachedIndex(data.categories);

                    STATE.categoryIndex = buildCategoryIndex(
                        data.categories
                    );

                    log('Índice atualizado.', {
                        total: STATE.categoryIndex.size,
                        lastSync: data.meta?.last_synced
                    });

                    return STATE.categoryIndex;

                } catch (error) {

                    logError(
                        'Falha ao atualizar índice.',
                        error
                    );

                    // Use expired cache when available.
                    if (
                        cached &&
                        Array.isArray(cached.categories)
                    ) {

                        log('Utilizando índice local expirado.');

                        STATE.categoryIndex = buildCategoryIndex(
                            cached.categories
                        );

                        return STATE.categoryIndex;

                    }

                    return null;

                }

            })();

            try {

                return await STATE.indexPromise;

            } finally {

                // Allow a new attempt if loading failed.
                if (!STATE.categoryIndex) {
                    STATE.indexPromise = null;
                }

            }

        }


        // ================================================
        // IMAGE URLS
        // ================================================

        function getFallbackUrl() {

            return (
                `${CONSTANTS.TWITCH_CDN}/ttv-static/` +
                `${encodeURIComponent(CONFIG.fallbackId)}-` +
                `${CONFIG.size}.jpg`
            );

        }


        function getCategoryImage(categoryUrl) {

            if (!categoryUrl) return '';

            const [width, height] = CONFIG.size.split('x');

            return categoryUrl
                .replace('{width}', width)
                .replace('{height}', height);

        }


        // ================================================
        // IMAGE PRELOADER
        // ================================================

        function preloadImage(url) {

            return new Promise(resolve => {

                const image = new Image();

                image.onload = () => {
                    resolve(true);
                };

                image.onerror = () => {
                    resolve(false);
                };

                image.src = url;

            });

        }


        // ================================================
        // ANIMATION UTILITIES
        // ================================================

        function getAnimationDuration(element) {

            const style = window.getComputedStyle(element);

            if (
                !style.animationName ||
                style.animationName === 'none'
            ) {
                return 0;
            }

            const durations = style.animationDuration
                .split(',')
                .map(value => {
                    const time = parseFloat(value) || 0;

                    return value.includes('ms')
                        ? time
                        : time * 1000;
                });

            const delays = style.animationDelay
                .split(',')
                .map(value => {
                    const time = parseFloat(value) || 0;

                    return value.includes('ms')
                        ? time
                        : time * 1000;
                });

            const iterations = style.animationIterationCount
                .split(',')
                .map(value => {
                    const count = parseFloat(value);

                    return Number.isFinite(count)
                        ? count
                        : 1;
                });

            let maximum = 0;

            for (let i = 0; i < durations.length; i++) {

                const duration = durations[i] || 0;
                const delay = delays[i] || 0;
                const iteration = iterations[i] || 1;

                maximum = Math.max(
                    maximum,
                    duration * iteration + delay
                );

            }

            return maximum;

        }


        function clearAnimationClasses(element) {

            element.classList.remove(
                'animate__animated',
                'animating'
            );

            // Remove animation classes left by previous transitions.
            for (const className of Array.from(element.classList)) {

                if (className.startsWith('animate__')) {
                    element.classList.remove(className);
                }

            }

        }


        // ================================================
        // RUN ANIMATE.CSS ANIMATION
        // ================================================

        function runAnimation(element, animationName) {

            let finished = false;
            let watchdog = null;

            let resolvePromise;

            const promise = new Promise(resolve => {
                resolvePromise = resolve;
            });


            function cleanup() {

                element.removeEventListener(
                    'animationend',
                    handleAnimationEnd
                );

                element.removeEventListener(
                    'animationcancel',
                    handleAnimationEnd
                );

                if (watchdog !== null) {
                    clearTimeout(watchdog);
                    watchdog = null;
                }

                element.classList.remove('animating');

            }


            function finish() {

                if (finished) return;

                finished = true;

                cleanup();

                resolvePromise();

            }


            function handleAnimationEnd(event) {

                // Ignore animations originating from child elements.
                if (event.target !== element) return;

                finish();

            }


            function cancel() {

                if (finished) return;

                finish();

                clearAnimationClasses(element);

            }


            // No animation requested.
            if (
                !animationName ||
                window.matchMedia(
                    '(prefers-reduced-motion: reduce)'
                ).matches
            ) {

                finish();

                return {
                    promise,
                    cancel
                };

            }


            clearAnimationClasses(element);


            // Prepare Animate.css classes.
            element.classList.add(
                'animate__animated',
                `animate__${animationName}`
            );

            if (CONFIG.animationSpeed) {

                element.classList.add(
                    CONFIG.animationSpeed
                );

            }


            element.classList.add('animating');


            // Force reflow before starting the animation.
            void element.offsetWidth;


            const duration = getAnimationDuration(element);


            // Invalid animation name or unavailable CSS.
            if (duration <= 0) {

                finish();

                return {
                    promise,
                    cancel
                };

            }


            element.addEventListener(
                'animationend',
                handleAnimationEnd
            );

            element.addEventListener(
                'animationcancel',
                handleAnimationEnd
            );


            // Safety fallback if animationend is not dispatched.
            watchdog = setTimeout(
                finish,
                duration + CONSTANTS.ANIMATION_TIMEOUT_PADDING
            );


            return {
                promise,
                cancel
            };

        }


        // ================================================
        // TRANSITION MANAGEMENT
        // ================================================

        function cancelCurrentTransition() {

            const transition = STATE.transition;

            if (!transition) return;

            transition.animations.forEach(animation => {
                animation.cancel();
            });

            // The incoming layer becomes the current layer.
            const incoming = ELEMENTS.layers[
                transition.incomingIndex
            ];

            const outgoing = ELEMENTS.layers[
                transition.outgoingIndex
            ];

            if (incoming) {

                clearAnimationClasses(incoming);

                incoming.classList.add('visible');

                incoming.style.zIndex = '1';

            }

            if (outgoing) {

                clearAnimationClasses(outgoing);

                outgoing.classList.remove('visible');

                outgoing.style.zIndex = '';

            }

            STATE.currentIndex = transition.incomingIndex;

            STATE.transition = null;

        }


        // ================================================
        // DISPLAY IMAGE
        // ================================================

        async function transitionToImage(url) {

            // Complete any previous transition safely.
            cancelCurrentTransition();


            const transitionVersion = ++STATE.transitionVersion;

            const outgoingIndex = STATE.currentIndex;

            const incomingIndex = outgoingIndex === 0
                ? 1
                : 0;


            const incoming = ELEMENTS.layers[incomingIndex];

            const outgoing = outgoingIndex >= 0
                ? ELEMENTS.layers[outgoingIndex]
                : null;


            // Prepare the incoming layer.
            clearAnimationClasses(incoming);

            incoming.classList.remove('visible');

            incoming.style.zIndex = '2';

            incoming.src = url;

            incoming.classList.add('visible');


            // No previous image: initial load.
            if (!outgoing) {

                STATE.currentIndex = incomingIndex;
                STATE.currentArtUrl = url;

                const animation = runAnimation(
                    incoming,
                    CONFIG.animationIn
                );

                STATE.transition = {
                    version: transitionVersion,
                    incomingIndex,
                    outgoingIndex: -1,
                    animations: [animation]
                };

                await animation.promise;

                if (
                    STATE.transition?.version === transitionVersion
                ) {

                    clearAnimationClasses(incoming);

                    incoming.classList.add('visible');

                    incoming.style.zIndex = '';

                    STATE.transition = null;

                }

                return;

            }


            // Keep the outgoing layer underneath.
            outgoing.style.zIndex = '1';


            // Start both animations together.
            const outgoingAnimation = runAnimation(
                outgoing,
                CONFIG.animationOut
            );

            const incomingAnimation = runAnimation(
                incoming,
                CONFIG.animationIn
            );


            STATE.currentIndex = incomingIndex;
            STATE.currentArtUrl = url;


            STATE.transition = {

                version: transitionVersion,

                outgoingIndex,
                incomingIndex,

                animations: [
                    outgoingAnimation,
                    incomingAnimation
                ]

            };


            await Promise.all([
                outgoingAnimation.promise,
                incomingAnimation.promise
            ]);


            // Ignore obsolete transitions.
            if (
                STATE.transition?.version !== transitionVersion
            ) {
                return;
            }


            // Finalize the transition.
            clearAnimationClasses(outgoing);

            clearAnimationClasses(incoming);

            outgoing.classList.remove('visible');

            incoming.classList.add('visible');

            outgoing.style.zIndex = '';
            incoming.style.zIndex = '';

            STATE.transition = null;


            log('Transição concluída.', url);

        }


        // ================================================
        // IMAGE MANAGEMENT
        // ================================================

        async function applyImage(url, isFallback = false) {

            if (!url) return false;


            if (url === STATE.currentArtUrl) {

                log('Imagem já está em exibição.');

                return true;

            }


            if (url === STATE.pendingArtUrl) {

                log('Imagem já está sendo carregada.');

                return false;

            }


            const version = ++STATE.imageVersion;

            STATE.pendingArtUrl = url;


            log(
                isFallback
                    ? 'Carregando imagem de fallback.'
                    : 'Carregando nova BoxArt.',
                url
            );


            const loaded = await preloadImage(url);


            // Ignore obsolete image requests.
            if (version !== STATE.imageVersion) {
                return false;
            }


            STATE.pendingArtUrl = '';


            if (!loaded) {

                logError('Falha ao carregar imagem.', url);


                if (!isFallback && CONFIG.fallback) {

                    return applyImage(
                        getFallbackUrl(),
                        true
                    );

                }

                return false;

            }


            await transitionToImage(url);


            log(
                isFallback
                    ? 'Fallback aplicado.'
                    : 'BoxArt atualizada.',
                url
            );


            return true;

        }


        // ================================================
        // CATEGORY RESOLUTION
        // ================================================

        async function resolveCategory(categoryName) {

            const index = await loadCategoryIndex();


            if (!index) {

                logError(
                    'Índice de categorias indisponível.'
                );

                if (CONFIG.fallback) {

                    return applyImage(
                        getFallbackUrl(),
                        true
                    );

                }

                return false;

            }


            const normalizedName = normalizeCategory(
                categoryName
            );

            const categoryUrl = index.get(normalizedName);


            if (!categoryUrl) {

                logError(
                    'Categoria não encontrada no índice.',
                    categoryName
                );

                if (CONFIG.fallback) {

                    return applyImage(
                        getFallbackUrl(),
                        true
                    );

                }

                return false;

            }


            const imageUrl = getCategoryImage(categoryUrl);

            if (!imageUrl) return false;


            return applyImage(imageUrl);

        }


        // ================================================
        // TWITCH CATEGORY REQUEST
        // ================================================

        async function checkBoxArt() {

            // Cancel the previous request if necessary.
            if (STATE.requestController) {

                STATE.requestController.abort();

            }


            const controller = new AbortController();

            STATE.requestController = controller;


            try {

                const apiUrl =
                    CONSTANTS.API_URL +
                    encodeURIComponent(CONFIG.channel);


                log(
                    'Consultando categoria.',
                    CONFIG.channel
                );


                const response = await fetch(
                    apiUrl,
                    {
                        method: 'GET',
                        cache: 'no-store',
                        signal: controller.signal
                    }
                );


                if (!response.ok) {

                    throw new Error(
                        `HTTP ${response.status}`
                    );

                }


                const categoryName = (
                    await response.text()
                ).trim();


                if (controller.signal.aborted) return;


                // Channel without a category.
                if (!categoryName) {

                    log('Canal sem categoria definida.');

                    STATE.currentCategory = '';

                    if (CONFIG.fallback) {

                        await applyImage(
                            getFallbackUrl(),
                            true
                        );

                    }

                    return;

                }


                // No category change.
                if (
                    categoryName === STATE.currentCategory
                ) {

                    log('Categoria sem alterações.');

                    return;

                }


                log(
                    'Nova categoria detectada.',
                    categoryName
                );


                const resolved = await resolveCategory(
                    categoryName
                );


                if (resolved) {

                    STATE.currentCategory = categoryName;

                }


            } catch (error) {

                if (error.name === 'AbortError') return;


                logError(
                    'Erro ao consultar categoria.',
                    error
                );


                // Preserve the last valid image.
                if (
                    !STATE.currentArtUrl &&
                    CONFIG.fallback
                ) {

                    await applyImage(
                        getFallbackUrl(),
                        true
                    );

                }

            } finally {

                if (
                    STATE.requestController === controller
                ) {

                    STATE.requestController = null;

                }

            }

        }


        // ================================================
        // UPDATE SCHEDULER
        // ================================================

        function scheduleNextCheck() {

            if (STATE.requestTimer) {

                clearTimeout(STATE.requestTimer);

            }


            STATE.requestTimer = setTimeout(
                async () => {

                    await checkBoxArt();

                    scheduleNextCheck();

                },
                CONFIG.interval
            );

        }


        // ================================================
        // OVERLAY VISIBILITY
        // ================================================

        async function hideOverlay() {

            if (STATE.currentIndex < 0) return;


            // Finish any ongoing category transition.
            cancelCurrentTransition();


            const current = ELEMENTS.layers[
                STATE.currentIndex
            ];


            if (!current || !current.classList.contains('visible')) {
                return;
            }


            log('Ocultando overlay.');


            const animation = runAnimation(
                current,
                CONFIG.animationOut
            );


            await animation.promise;


            if (STATE.isDocumentHidden) {

                clearAnimationClasses(current);

                current.classList.remove('visible');

                current.style.zIndex = '';

            }

        }


        async function showOverlay() {

            if (STATE.currentIndex < 0) return;


            const current = ELEMENTS.layers[
                STATE.currentIndex
            ];


            if (!current) return;


            log('Exibindo overlay.');


            clearAnimationClasses(current);

            current.classList.add('visible');


            const animation = runAnimation(
                current,
                CONFIG.animationIn
            );


            await animation.promise;


            clearAnimationClasses(current);

            current.classList.add('visible');

            current.style.zIndex = '';

        }


        function handleVisibilityChange() {

            STATE.isDocumentHidden = document.hidden;


            if (document.hidden) {

                hideOverlay();

            } else {

                showOverlay();

            }

        }


        // ================================================
        // INITIALIZATION
        // ================================================

        async function initialize() {

            if (!validateConfiguration()) return;


            log('Overlay inicializado.', {

                channel: CONFIG.channel,

                size: CONFIG.size,

                interval: CONFIG.interval / 1000,

                fallback: CONFIG.fallback,

                fit: CONFIG.fit,

                animationIn: CONFIG.animationIn || 'disabled',

                animationOut: CONFIG.animationOut || 'disabled',

                animationSpeed:
                    CONFIG.animationSpeed || 'normal'

            });


            document.addEventListener(
                'visibilitychange',
                handleVisibilityChange
            );


            await checkBoxArt();


            scheduleNextCheck();

        }


        // ================================================
        // START
        // ================================================

        initialize();


    })();