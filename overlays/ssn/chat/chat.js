
(() => {
    'use strict';

    // ==========================================
    // URL PARAMS / CONFIG
    // ==========================================

    const urlParams = new URLSearchParams(window.location.search);

    function getParam(name) {
        for (const [key, value] of urlParams.entries()) {
            if (key.toLowerCase() === name.toLowerCase()) return value;
        }
        return null;
    }

    function hasParam(name) {
        return [...urlParams.keys()].some(
            key => key.toLowerCase() === name.toLowerCase()
        );
    }

    function parseLimit(value, fallback = Infinity) {
        if (value === null || value.trim() === '') return fallback;

        const number = Number(value);

        return Number.isFinite(number)
            ? Math.max(0, Math.floor(number))
            : fallback;
    }

    const CONFIG = {
        roomID: getParam('session') || 'iWWnKL28tQ',
        password: 'false',
        featuredMode: false,
        reversed: hasParam('reverse'),
        darkMode: hasParam('darkmode'),
        hideCommands: hasParam('hidecommands'),
        useUserColor: hasParam('usercolor'),
        strictMode: hasParam('strictmode'),
        strictModeWindow: 10,

        messageDuration: Number(getParam('messageduration')) > 0
            ? Number(getParam('messageduration'))
            : 30000,

        maxBadges: parseLimit(getParam('limitbadges')),
        maxMessages: parseLimit(getParam('limit')),

        serverURL: getParam('server') ||
            getParam('server2') ||
            (hasParam('localserver')
                ? 'ws://127.0.0.1:3000'
                : 'wss://io.socialstream.ninja'),

        useSocket: hasParam('server') ||
            hasParam('server2') ||
            hasParam('localserver')
    };

    // ==========================================
    // DOM
    // ==========================================

    const DOM = {
        container: document.querySelector('.main-container'),

        templates: {
            message: document.getElementById('message-template'),
            link: document.getElementById('link-template'),
            mention: document.getElementById('mention-template'),
            embed: document.getElementById('embed-template')
        }
    };

    if (!DOM.container || !DOM.templates.message?.content) {
        console.error(
            '[Chat Overlay] Container ou template de mensagem não encontrado.'
        );
        return;
    }

    // ==========================================
    // STATE
    // ==========================================

    const state = {
        socket: null,
        iframe: null,
        reconnectAttempts: 0,
        reconnectTimer: null,
        shouldReconnect: true,
        messageTimers: new WeakMap(),
        recentMessages: [],
        messageSequence: 0,
        iframeMessageHandler: null,
        visibilityHandler: null,
        backgroundObserver: null,
        contrastFrame: null
    };

    if (CONFIG.reversed) {
        DOM.container.classList.add('reverse');
    }

    // ==========================================
    // GENERIC HELPERS
    // ==========================================

    const isObject = value =>
        value !== null && typeof value === 'object';

    const safeText = value =>
        value?.toString?.() || '';

    const nextFrame = () =>
        new Promise(resolve => requestAnimationFrame(resolve));

    function createElement(tag, className = '') {
        const element = document.createElement(tag);

        if (className) {
            element.className = className;
        }

        return element;
    }

    function isSafeImageURL(value) {
        if (!value) return false;

        try {
            const url = new URL(value, document.baseURI);

            return ['http:', 'https:', 'blob:'].includes(url.protocol) ||
                /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(value);
        } catch {
            return false;
        }
    }

    function isSafeLinkURL(value) {
        try {
            const url = new URL(value, document.baseURI);

            return ['http:', 'https:'].includes(url.protocol);
        } catch {
            return false;
        }
    }

    function decodeHTMLEntities(value) {
        const textarea = document.createElement('textarea');

        textarea.innerHTML = value;

        return textarea.value;
    }

    // ==========================================
    // COLOR HELPERS
    // ==========================================

    function normalizeColor(color) {
        if (!color) return '';

        let normalized = safeText(color).trim();

        if (/^[A-Fa-f0-9]{3}$/.test(normalized)) {
            normalized = `#${normalized}`;
        }

        if (/^[A-Fa-f0-9]{6}$/.test(normalized)) {
            normalized = `#${normalized}`;
        }

        const temp = document.createElement('div');

        temp.style.color = normalized;

        if (!temp.style.color) return '';

        document.body.appendChild(temp);

        const computed = getComputedStyle(temp).color;

        temp.remove();

        return computed;
    }

    function parseRGBColor(color) {
        if (!color) return null;

        const match = color.match(
            /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i
        );

        if (!match) return null;

        let alpha = match[4] === undefined
            ? 1
            : parseFloat(match[4]);

        if (match[4]?.includes('%')) {
            alpha /= 100;
        }

        return {
            red: Math.min(255, Math.max(0, Number(match[1]))),
            green: Math.min(255, Math.max(0, Number(match[2]))),
            blue: Math.min(255, Math.max(0, Number(match[3]))),
            alpha: Math.min(1, Math.max(0, alpha))
        };
    }

    function blendColors(foreground, background) {
        const alpha = foreground.alpha;

        return {
            red: foreground.red * alpha +
                background.red * (1 - alpha),

            green: foreground.green * alpha +
                background.green * (1 - alpha),

            blue: foreground.blue * alpha +
                background.blue * (1 - alpha)
        };
    }

    function getEffectiveBackgroundColor(element) {
        if (!element) {
            return { red: 255, green: 255, blue: 255 };
        }

        const layers = [];

        let current = element;

        // Coleta os backgrounds desde o elemento
        // até o elemento raiz do documento.
        while (current && current.nodeType === Node.ELEMENT_NODE) {
            const style = getComputedStyle(current);
            const color = parseRGBColor(style.backgroundColor);

            if (color && color.alpha > 0) {
                layers.push(color);
            }

            current = current.parentElement;
        }

        // O canvas padrão do navegador é considerado branco.
        let background = {
            red: 255,
            green: 255,
            blue: 255
        };

        // Aplica os backgrounds do mais externo ao mais interno.
        for (let i = layers.length - 1; i >= 0; i--) {
            background = blendColors(layers[i], background);
        }

        return background;
    }

    function getRelativeLuminance(color) {
        function linearize(value) {
            value /= 255;

            return value <= 0.04045
                ? value / 12.92
                : Math.pow((value + 0.055) / 1.055, 2.4);
        }

        const red = linearize(color.red);
        const green = linearize(color.green);
        const blue = linearize(color.blue);

        return (
            0.2126 * red +
            0.7152 * green +
            0.0722 * blue
        );
    }

    // ==========================================
    // AUTOMATIC USERNAME CONTRAST
    //
    // Sempre ativo.
    // Não depende de parâmetros da URL.
    //
    // Fundo escuro  -> .dark-text
    // Fundo claro   -> remove .dark-text
    // ==========================================

    function updateUserNameContrast(element) {
        if (!element) return;

        const background = getEffectiveBackgroundColor(element);
        const luminance = getRelativeLuminance(background);

        // Limite de luminosidade para escolher
        // entre texto claro e texto escuro.
        const useLightText = luminance < 0.179;

        element.classList.toggle('dark-text', useLightText);
    }

    function updateAllUserNameContrasts() {
        const usernames = DOM.container.querySelectorAll(
            '.chat-user-name'
        );

        usernames.forEach(updateUserNameContrast);
    }

    function scheduleContrastUpdate() {
        if (state.contrastFrame !== null) return;

        state.contrastFrame = requestAnimationFrame(() => {
            state.contrastFrame = null;
            updateAllUserNameContrasts();
        });
    }

    // ==========================================
    // BACKGROUND CHANGE OBSERVER
    //
    // Reavalia o contraste quando classes ou
    // estilos que podem alterar o background mudam.
    // ==========================================

    function setupBackgroundObserver() {
        if (!document.body || !window.MutationObserver) return;

        state.backgroundObserver = new MutationObserver(() => {
            scheduleContrastUpdate();
        });

        state.backgroundObserver.observe(document.body, {
            attributes: true,
            subtree: true,
            attributeFilter: ['class', 'style']
        });

        window.addEventListener(
            'resize',
            scheduleContrastUpdate,
            { passive: true }
        );
    }

    // ==========================================
    // HEIGHT / LAYOUT
    // ==========================================

    function getTrueHeight(element) {
        if (!element) return 0;

        const style = getComputedStyle(element);

        const marginTop = parseFloat(style.marginTop) || 0;
        const marginBottom = parseFloat(style.marginBottom) || 0;

        return element.scrollHeight + marginTop + marginBottom;
    }

    async function waitForImageLoad(image, timeout = 4000) {
        if (!image || image.complete) return;

        await new Promise(resolve => {
            let finished = false;

            const finish = () => {
                if (finished) return;

                finished = true;

                clearTimeout(timer);

                image.removeEventListener('load', finish);
                image.removeEventListener('error', finish);

                resolve();
            };

            const timer = setTimeout(finish, timeout);

            image.addEventListener('load', finish, { once: true });
            image.addEventListener('error', finish, { once: true });

            if (image.complete) finish();
        });
    }

    // ==========================================
    // TEMPLATE HELPERS
    // ==========================================

    function createTemplateElement(template, selector, text, isLink = false) {
        const element = template?.content
            ?.querySelector(selector)
            ?.cloneNode(true);

        if (!element) {
            const fallback = createElement(
                isLink ? 'a' : 'span',
                isLink ? 'link' : 'mention'
            );

            fallback.textContent = text;

            if (isLink) {
                fallback.href = text;
                fallback.target = '_blank';
                fallback.rel = 'noopener noreferrer';
            }

            return fallback;
        }

        element.textContent = text;

        if (isLink && element.tagName === 'A') {
            element.href = text;
            element.target = '_blank';
            element.rel = 'noopener noreferrer';
        }

        return element;
    }

    function createEmbedElement() {
        const element = DOM.templates.embed?.content
            ?.querySelector('.embed')
            ?.cloneNode(true);

        return element || createElement('span', 'embed');
    }

    // ==========================================
    // CONTENT IMAGE / GIF
    // ==========================================

    function createContentImage(src, alt = 'Chat image') {
        if (!isSafeImageURL(src)) return null;

        const wrapper = createElement('div', 'content-media');
        const image = createElement('img', 'content-image');

        image.src = src;
        image.alt = alt;
        image.loading = 'eager';
        image.decoding = 'async';

        image.onerror = () => wrapper.remove();

        wrapper.appendChild(image);

        return { wrapper, image };
    }

    // ==========================================
    // MESSAGE FORMATTERS
    // ==========================================

    function appendFormattedText(fragment, text) {
        const pattern = /https?:\/\/[^\s<>"')]+|@[A-Za-z0-9_-]{4,}/gi;

        let lastIndex = 0;
        let match;

        while ((match = pattern.exec(text)) !== null) {
            let value = match[0];

            let isLink = /^https?:\/\//i.test(value);

            if (isLink) {
                value = value.replace(/[.,!?;:]+$/, '');

                if (!isSafeLinkURL(value)) {
                    isLink = false;
                }
            }

            // Evita transformar partes de endereços
            // de e-mail em menções.
            if (
                !isLink &&
                match.index > 0 &&
                /[A-Za-z0-9._%+-]/.test(text[match.index - 1])
            ) {
                continue;
            }

            if (match.index > lastIndex) {
                fragment.appendChild(
                    document.createTextNode(
                        text.slice(lastIndex, match.index)
                    )
                );
            }

            if (isLink) {
                fragment.appendChild(
                    createTemplateElement(
                        DOM.templates.link,
                        '.link',
                        value,
                        true
                    )
                );
            } else if (value.startsWith('@')) {
                fragment.appendChild(
                    createTemplateElement(
                        DOM.templates.mention,
                        '.mention',
                        value
                    )
                );
            } else {
                fragment.appendChild(
                    document.createTextNode(value)
                );
            }

            lastIndex = match.index + value.length;

            if (isLink && value.length < match[0].length) {
                fragment.appendChild(
                    document.createTextNode(
                        match[0].slice(value.length)
                    )
                );

                lastIndex = match.index + match[0].length;
            }
        }

        if (lastIndex < text.length) {
            fragment.appendChild(
                document.createTextNode(text.slice(lastIndex))
            );
        }
    }

    // ==========================================
    // EMBED / REPLY DETECTION
    // ==========================================

    const EMBED_SELECTORS = [
        '.embed',
        '.reply',
        '.reply-container',
        '.quoted-message',
        '.quotedMessage',
        '[data-reply]',
        '[data-embed]'
    ].join(',');

    function isEmbedNode(node) {
        return node.nodeType === Node.ELEMENT_NODE &&
            node.matches(EMBED_SELECTORS);
    }

    function renderEmbed(source, destination) {
        const embed = createEmbedElement();

        for (const child of source.childNodes) {
            renderSafeNode(child, embed);
        }

        destination.appendChild(embed);
    }

    // ==========================================
    // SAFE HTML RENDERING
    //
    // Interpreta somente elementos HTML permitidos.
    // Nenhum HTML recebido é inserido diretamente.
    // ==========================================

    const ALLOWED_FORMAT_TAGS = new Set([
        'B', 'STRONG',
        'I', 'EM',
        'U',
        'S', 'STRIKE', 'DEL',
        'MARK',
        'SMALL',
        'SUB', 'SUP',
        'CODE',
        'BR',
        'P',
        'SPAN',
        'DIV'
    ]);

    function renderSafeNode(source, destination) {
        if (!source) return;

        // Texto simples.
        if (source.nodeType === Node.TEXT_NODE) {
            appendFormattedText(
                destination,
                source.textContent || ''
            );

            return;
        }

        if (source.nodeType !== Node.ELEMENT_NODE) return;

        // Detecta embeds mesmo quando estão aninhados
        // dentro de outros elementos.
        if (isEmbedNode(source)) {
            renderEmbed(source, destination);
            return;
        }

        const tag = source.tagName.toUpperCase();

        // Imagens.
        if (tag === 'IMG') {
            const src = source.getAttribute('src') || '';

            const image = createContentImage(
                decodeHTMLEntities(src),
                source.getAttribute('alt') || 'Chat image'
            );

            if (image) {
                destination.appendChild(image.wrapper);
            }

            return;
        }

        // Links.
        if (tag === 'A') {
            const href = source.getAttribute('href') || '';

            if (isSafeLinkURL(href)) {
                const link = createElement('a', 'link');

                link.href = href;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';

                for (const child of source.childNodes) {
                    renderSafeNode(child, link);
                }

                destination.appendChild(link);
            } else {
                for (const child of source.childNodes) {
                    renderSafeNode(child, destination);
                }
            }

            return;
        }

        // Tags não permitidas são descartadas,
        // mas seu conteúdo textual é preservado.
        if (!ALLOWED_FORMAT_TAGS.has(tag)) {
            for (const child of source.childNodes) {
                renderSafeNode(child, destination);
            }

            return;
        }

        const safeElement = document.createElement(
            tag.toLowerCase()
        );

        // Nenhum atributo recebido é copiado.
        for (const child of source.childNodes) {
            renderSafeNode(child, safeElement);
        }

        destination.appendChild(safeElement);
    }

    // ==========================================
    // MESSAGE HTML PARSER
    // ==========================================

    function formatMessageText(text = '') {
        const fragment = document.createDocumentFragment();
        const original = safeText(text);

        if (!original) return fragment;

        const parser = new DOMParser();

        const parsed = parser.parseFromString(
            original,
            'text/html'
        );

        let root = parsed.body;

        // Caso o conteúdo chegue com HTML escapado.
        // Decodifica somente quando identifica uma
        // estrutura HTML conhecida.
        if (
            root.childNodes.length === 1 &&
            root.firstChild.nodeType === Node.TEXT_NODE &&
            /&lt;\s*(?:span|div|i|b|em|strong|img|blockquote)\b/i.test(original)
        ) {
            const decoded = decodeHTMLEntities(original);

            const decodedDocument = parser.parseFromString(
                decoded,
                'text/html'
            );

            if (decodedDocument.body.children.length) {
                root = decodedDocument.body;
            }
        }

        for (const node of [...root.childNodes]) {
            renderSafeNode(node, fragment);
        }

        return fragment;
    }

    // ==========================================
    // BADGES
    // ==========================================

    function createBadge(src) {
        if (!isSafeImageURL(src)) return null;

        const element = createElement('img', 'badge');

        element.src = src;
        element.alt = '';

        element.onerror = () => element.remove();

        return element;
    }

    function createSVGbadge(html) {
        if (!html) return null;

        const allowedTags = new Set([
            'path', 'circle', 'rect', 'line', 'polyline',
            'polygon', 'ellipse', 'g', 'defs',
            'lineargradient', 'radialgradient',
            'stop', 'clippath', 'mask'
        ]);

        const allowedAttributes = new Set([
            'd', 'fill', 'fill-rule', 'fill-opacity', 'stroke',
            'stroke-width', 'stroke-linecap', 'stroke-linejoin',
            'stroke-opacity', 'viewbox', 'x', 'y', 'x1', 'y1',
            'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width',
            'height', 'points', 'transform', 'offset', 'stop-color',
            'stop-opacity', 'opacity', 'clip-path', 'mask', 'class'
        ]);

        const parser = new DOMParser();

        const parsed = parser.parseFromString(
            `<svg xmlns="http://www.w3.org/2000/svg">${html}</svg>`,
            'image/svg+xml'
        );

        if (parsed.querySelector('parsererror')) return null;

        const wrapper = createElement('span', 'badge');

        const svg = document.createElementNS(
            'http://www.w3.org/2000/svg',
            'svg'
        );

        function copySafeNode(source, destination) {
            for (const child of source.children) {
                const tag = child.localName.toLowerCase();

                if (!allowedTags.has(tag)) continue;

                const safeChild = document.createElementNS(
                    'http://www.w3.org/2000/svg',
                    child.localName
                );

                for (const attribute of child.attributes) {
                    const name = attribute.name.toLowerCase();
                    const value = attribute.value;

                    if (!allowedAttributes.has(name)) continue;

                    if (/url\s*\(|javascript:|expression/i.test(value)) {
                        continue;
                    }

                    safeChild.setAttribute(
                        attribute.name,
                        value
                    );
                }

                copySafeNode(child, safeChild);

                destination.appendChild(safeChild);
            }
        }

        copySafeNode(parsed.documentElement, svg);

        if (!svg.children.length) return null;

        wrapper.appendChild(svg);

        return wrapper;
    }

    function createSource(platform) {
        if (!platform) return null;

        return createElement('span', `source ${platform}`);
    }

    // ==========================================
    // MESSAGE REMOVE
    // ==========================================

    function removeMessage(messageElement) {
        if (!messageElement) return;

        const timeout = state.messageTimers.get(messageElement);

        if (timeout) {
            clearTimeout(timeout);
        }

        state.messageTimers.delete(messageElement);

        messageElement.remove();
    }

    // ==========================================
    // MESSAGE VALIDATION
    // ==========================================

    function isValidMessage(data) {
        if (!data) return false;

        const hasText = Boolean(data.chatmessage);
        const hasImage = Boolean(data.contentimg);

        if (!data.chatname || (!hasText && !hasImage)) {
            return false;
        }

        if (data.hasDonation || data.donation) {
            return false;
        }

        if (
            CONFIG.hideCommands &&
            hasText &&
            safeText(data.chatmessage).startsWith('!')
        ) {
            return false;
        }

        return true;
    }

    // ==========================================
    // STRICT MODE
    // ==========================================

    function normalizeMessageContent(data) {
        const text = safeText(data.chatmessage)
            .trim()
            .replace(/\s+/g, ' ')
            .toLowerCase();

        const image = safeText(data.contentimg).trim();

        return `text:${text}|image:${image}`;
    }

    function getUserIdentity(data) {
        const userID =
            data.userid ||
            data.userId ||
            data.chatid ||
            data.chatId ||
            data.uid;

        const identity = userID
            ? safeText(userID)
            : safeText(data.chatname).trim().toLowerCase();

        const platform = safeText(data.type).toLowerCase();

        return `${platform}:${identity}`;
    }

    function shouldDisplayMessage(data) {
        if (!CONFIG.strictMode) return true;

        const signature =
            `${getUserIdentity(data)}|${normalizeMessageContent(data)}`;

        if (state.recentMessages.includes(signature)) {
            return false;
        }

        state.recentMessages.push(signature);

        if (state.recentMessages.length > CONFIG.strictModeWindow) {
            state.recentMessages.shift();
        }

        return true;
    }

    // ==========================================
    // MESSAGE ELEMENT CREATION
    // ==========================================

    function createMessageElement() {
        const fragment = DOM.templates.message.content.cloneNode(true);

        const elements = {
            messageElement: fragment.querySelector('.chat'),
            usernameElement: fragment.querySelector('.chat-user-name'),
            badgesContainer: fragment.querySelector('.chat-user-badges'),
            messageContent: fragment.querySelector('.chat-message-content')
        };

        if (Object.values(elements).some(element => !element)) {
            console.error(
                '[Chat Overlay] O template de mensagem está incompleto.'
            );

            return null;
        }

        return elements;
    }

    // ==========================================
    // USER COLOR
    // ==========================================

    function getUserColor(data) {
        return data.nameColor ||
            data.chatnameColor ||
            data.textColor ||
            data.color ||
            '#030712';
    }

    function applyUserColor(element, color) {
        if (!element || !color) return;

        const normalizedColor = normalizeColor(color);

        if (!normalizedColor) return;

        // Preserva a cor personalizada disponibilizada
        // pela plataforma quando usercolor está ativo.
        //
        // A classe dark-text NÃO é definida aqui.
        // Ela é controlada exclusivamente pela
        // detecção automática do background.
        element.style.setProperty(
            '--color',
            normalizedColor,
            'important'
        );
    }

    // ==========================================
    // SOURCE
    // ==========================================

    function renderSource(container, platform) {
        const source = createSource(platform);

        if (source) {
            container.appendChild(source);
        }
    }

    // ==========================================
    // BADGES RENDERING
    // ==========================================

    function renderBadges(container, badges) {
        if (!Array.isArray(badges)) return;

        for (const badge of badges.slice(0, CONFIG.maxBadges)) {
            let badgeElement = null;

            if (isObject(badge)) {
                if (badge.type === 'img' && badge.src) {
                    badgeElement = createBadge(badge.src);
                } else if (badge.type === 'svg' && badge.html) {
                    badgeElement = createSVGbadge(badge.html);
                }
            } else {
                badgeElement = createBadge(badge);
            }

            if (badgeElement) {
                container.appendChild(badgeElement);
            }
        }
    }

    // ==========================================
    // MESSAGE CONTENT
    // ==========================================

    function renderMessageContent(content, data) {
        const { chatmessage, contentimg, meta } = data;

        if (chatmessage) {
            content.appendChild(
                formatMessageText(chatmessage)
            );
        }

        if (contentimg) {
            const image = createContentImage(
                contentimg,
                meta?.gifLabel || 'Chat image'
            );

            if (image) {
                content.appendChild(image.wrapper);
            }
        }

        return [
            ...content.querySelectorAll('.content-image')
        ];
    }

    // ==========================================
    // MESSAGE INSERTION
    // ==========================================

    function insertMessage(messageElement) {
        if (CONFIG.reversed) {
            const firstMessage = DOM.container.querySelector('.chat');

            if (firstMessage) {
                DOM.container.insertBefore(
                    messageElement,
                    firstMessage
                );
            } else {
                DOM.container.appendChild(messageElement);
            }

            return;
        }

        DOM.container.appendChild(messageElement);
    }

    // ==========================================
    // MESSAGE LIMIT
    // ==========================================

    function enforceMessageLimit() {
        if (!Number.isFinite(CONFIG.maxMessages)) return;

        while (true) {
            const messages = DOM.container.querySelectorAll('.chat');

            if (messages.length <= CONFIG.maxMessages) break;

            const oldestMessage = CONFIG.reversed
                ? messages[messages.length - 1]
                : messages[0];

            if (!oldestMessage) break;

            removeMessage(oldestMessage);
        }
    }

    // ==========================================
    // AUTO REMOVE
    // ==========================================

    function scheduleMessageRemoval(messageElement) {
        const timeout = setTimeout(
            () => removeMessage(messageElement),
            CONFIG.messageDuration + 250
        );

        state.messageTimers.set(messageElement, timeout);
    }

    // ==========================================
    // MESSAGE CREATION
    // ==========================================

    async function addMessageToOverlay(data) {
        if (!isValidMessage(data) || CONFIG.maxMessages === 0) {
            return;
        }

        if (!shouldDisplayMessage(data)) return;

        const elements = createMessageElement();

        if (!elements) return;

        const {
            messageElement,
            usernameElement,
            badgesContainer,
            messageContent
        } = elements;

        const {
            chatname,
            type,
            chatbadges,
            mid
        } = data;

        messageElement.id =
            `chat-${Date.now()}-${++state.messageSequence}`;

        if (mid) {
            messageElement.dataset.sourceId = safeText(mid);
        }

        messageElement.dataset.platform = type || '';
        messageElement.dataset.from = chatname;

        messageElement.classList.toggle(
            'dark',
            CONFIG.darkMode
        );

        usernameElement.textContent = chatname;

        usernameElement.classList.toggle(
            'own',
            CONFIG.useUserColor
        );

        // A cor personalizada continua opcional.
        if (CONFIG.useUserColor) {
            applyUserColor(
                usernameElement,
                getUserColor(data)
            );
        }

        renderSource(badgesContainer, type);

        renderBadges(
            badgesContainer,
            chatbadges
        );

        const contentImages = renderMessageContent(
            messageContent,
            data
        );

        insertMessage(messageElement);

        void messageElement.offsetWidth;

        // IMPORTANTE:
        // A detecção é executada sempre, sem depender
        // de qualquer parâmetro da URL.
        //
        // Executamos após inserir a mensagem no DOM,
        // para conseguir consultar o background real
        // dos elementos ancestrais.
        updateUserNameContrast(usernameElement);

        if (contentImages.length) {
            await Promise.all(
                contentImages.map(image => waitForImageLoad(image))
            );
        }

        if (!messageElement.isConnected) return;

        DOM.container.scrollTo({
            top: DOM.container.scrollHeight,
            behavior: 'smooth'
        });

        await nextFrame();

        if (!messageElement.isConnected) return;

        // Reavalia após o layout e a aplicação
        // dos estilos da mensagem.
        updateUserNameContrast(usernameElement);

        messageElement.style.setProperty(
            'max-height',
            `${getTrueHeight(messageElement)}px`,
            'important'
        );

        messageElement.style.setProperty(
            'animation-delay',
            `0s, ${CONFIG.messageDuration}ms`
        );

        scheduleMessageRemoval(messageElement);

        enforceMessageLimit();
    }

    // ==========================================
    // IFRAME BRIDGE
    // ==========================================

    function createBridgeIframe() {
        const iframe = document.createElement('iframe');

        iframe.src = CONFIG.featuredMode
            ? `https://vdo.socialstream.ninja/?ln&password=${CONFIG.password}&salt=vdo.ninja&label=overlay&exclude=${encodeURIComponent(CONFIG.roomID)}&scene&novideo&noaudio&cleanoutput&room=${encodeURIComponent(CONFIG.roomID)}`
            : `https://vdo.socialstream.ninja/?ln&salt=vdo.ninja&password=${CONFIG.password}&push&label=dock&vd=0&ad=0&novideo&noaudio&autostart&cleanoutput&room=${encodeURIComponent(CONFIG.roomID)}`;

        iframe.allow = 'midi;geolocation;microphone;';

        iframe.style.cssText =
            'width:0;height:0;position:fixed;left:-100px;top:-100px;border:0;pointer-events:none;';

        document.body.appendChild(iframe);

        state.iframe = iframe;

        state.iframeMessageHandler = ({ source, data }) => {
            if (source !== iframe.contentWindow) return;

            const overlayData = data?.dataReceived?.overlayNinja;

            if (overlayData) {
                addMessageToOverlay(overlayData);
            }
        };

        window.addEventListener(
            'message',
            state.iframeMessageHandler
        );

        return iframe;
    }

    // ==========================================
    // WEBSOCKET RECONNECTION
    // ==========================================

    function scheduleSocketReconnect() {
        if (
            !CONFIG.useSocket ||
            !state.shouldReconnect ||
            state.reconnectTimer
        ) {
            return;
        }

        state.reconnectAttempts++;

        const delay = Math.min(
            100 * state.reconnectAttempts,
            5000
        );

        state.reconnectTimer = setTimeout(() => {
            state.reconnectTimer = null;

            connectSocket();
        }, delay);
    }

    // ==========================================
    // WEBSOCKET
    // ==========================================

    function connectSocket() {
        if (!CONFIG.useSocket || !state.shouldReconnect) {
            return;
        }

        if (
            state.socket &&
            (
                state.socket.readyState === WebSocket.OPEN ||
                state.socket.readyState === WebSocket.CONNECTING
            )
        ) {
            return;
        }

        if (state.reconnectTimer) {
            clearTimeout(state.reconnectTimer);
            state.reconnectTimer = null;
        }

        let socket;

        try {
            socket = new WebSocket(CONFIG.serverURL);
        } catch (error) {
            console.error(
                '[WebSocket] Falha ao criar conexão:',
                error
            );

            scheduleSocketReconnect();

            return;
        }

        state.socket = socket;

        socket.onopen = () => {
            if (state.socket !== socket) return;

            state.reconnectAttempts = 0;

            socket.send(JSON.stringify({
                join: CONFIG.roomID,
                out: 3,
                in: 4
            }));
        };

        socket.onmessage = ({ data }) => {
            if (!data || state.socket !== socket) return;

            try {
                const parsed = JSON.parse(data);

                if (parsed) {
                    addMessageToOverlay(parsed);
                }
            } catch (error) {
                console.error(
                    '[WebSocket] Parse error:',
                    error,
                    data
                );
            }
        };

        socket.onerror = error => {
            if (state.socket === socket) {
                console.error('[WebSocket] Error:', error);
            }
        };

        socket.onclose = () => {
            if (state.socket !== socket) return;

            state.socket = null;

            scheduleSocketReconnect();
        };
    }

    // ==========================================
    // VISIBILITY RECOVERY
    // ==========================================

    state.visibilityHandler = () => {
        if (
            document.visibilityState !== 'visible' ||
            !CONFIG.useSocket
        ) {
            return;
        }

        if (
            state.socket &&
            (
                state.socket.readyState === WebSocket.OPEN ||
                state.socket.readyState === WebSocket.CONNECTING
            )
        ) {
            return;
        }

        if (state.reconnectTimer) {
            clearTimeout(state.reconnectTimer);
            state.reconnectTimer = null;
        }

        connectSocket();
    };

    document.addEventListener(
        'visibilitychange',
        state.visibilityHandler
    );

    // ==========================================
    // CLEANUP
    // ==========================================

    function cleanup() {
        state.shouldReconnect = false;

        if (state.reconnectTimer) {
            clearTimeout(state.reconnectTimer);
            state.reconnectTimer = null;
        }

        if (state.contrastFrame !== null) {
            cancelAnimationFrame(state.contrastFrame);
            state.contrastFrame = null;
        }

        if (state.backgroundObserver) {
            state.backgroundObserver.disconnect();
            state.backgroundObserver = null;
        }

        window.removeEventListener(
            'resize',
            scheduleContrastUpdate
        );

        if (state.socket) {
            state.socket.onclose = null;
            state.socket.onopen = null;
            state.socket.onmessage = null;
            state.socket.onerror = null;

            state.socket.close();
            state.socket = null;
        }

        if (state.iframeMessageHandler) {
            window.removeEventListener(
                'message',
                state.iframeMessageHandler
            );
        }

        if (state.visibilityHandler) {
            document.removeEventListener(
                'visibilitychange',
                state.visibilityHandler
            );
        }

        if (state.iframe) {
            state.iframe.remove();
            state.iframe = null;
        }

        DOM.container.querySelectorAll('.chat').forEach(
            removeMessage
        );
    }

    window.addEventListener(
        'beforeunload',
        cleanup,
        { once: true }
    );

    // ==========================================
    // INIT
    // ==========================================

    // Inicializa a observação de alterações no background.
    setupBackgroundObserver();

    // Verifica mensagens que eventualmente já estejam
    // presentes no container.
    updateAllUserNameContrasts();

    createBridgeIframe();

    connectSocket();

})();
