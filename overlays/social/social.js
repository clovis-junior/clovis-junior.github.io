(() => {
    "use strict";

    // CONFIGURAÇÕES PADRÃO

    const DEFAULTS = {
        socials: "",
        duration: 5000,
        animationIn: "fadeInUp",
        animationOut: "fadeOutDown",
        animationSpeed: ""
    };

    const ICONS_URL = "/icons.svg";

    const AVAILABLE_NETWORKS = new Set([
        "discord",
        "facebook",
        "instagram",
        "kick",
        "rumble",
        "tiktok",
        "twitch",
        "x",
        "youtube",
        "youtube-shorts"
    ]);

    const NETWORK_ALIASES = {
        twitter: "x",
        youtube_shorts: "youtube-shorts",
        shorts: "youtube-shorts"
    };

    const ANIMATION_PREFIX = "animate__";

    // PARÂMETROS DA URL
    const urlParams = new URLSearchParams(window.location.search);

    function getParam(name, fallback = "") {
        const target = name.toLowerCase();

        for (const [key, value] of urlParams.entries()) {
            if (key.toLowerCase() === target) return value;
        }

        return fallback;
    }

    function hasParam(name) {
        const target = name.toLowerCase();

        for (const key of urlParams.keys()) {
            if (key.toLowerCase() === target) return true;
        }

        return false;
    }

    function getNumber(name, fallback, min, max) {
        const value = Number(getParam(name, fallback));
        if (!Number.isFinite(value)) return fallback;
        return Math.min(max, Math.max(min, value));
    }

    // ANIMATE.CSS
    function normalizeAnimation(name) {
        name = String(name || "").trim();

        if (!name || name.toLowerCase() === "none") {
            return "";
        }

        // Permite informar somente o nome da animação.
        name = name.replace(/^animate__/i, "");

        if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) {
            return "";
        }

        return ANIMATION_PREFIX + name;
    }

    function normalizeSpeed(speed) {
        const speeds = {
            slow: "animate__slow",
            slower: "animate__slower",
            fast: "animate__fast",
            faster: "animate__faster"
        };

        return speeds[String(speed).toLowerCase()] || "";
    }

    const config = {
        duration: getNumber(
            "duration",
            DEFAULTS.duration,
            500,
            120000
        ),

        animationIn: normalizeAnimation(
            getParam("animationIn", DEFAULTS.animationIn)
        ),

        animationOut: normalizeAnimation(
            getParam("animationOut", DEFAULTS.animationOut)
        ),

        animationSpeed: normalizeSpeed(
            getParam("animationSpeed", DEFAULTS.animationSpeed)
        )
    };

    // REDES SOCIAIS
    function normalizeNetwork(network) {
        network = String(network || "").trim().toLowerCase();

        return NETWORK_ALIASES[network] || network;
    }

    function normalizeHandle(handle) {
        return String(handle || "").trim().toLowerCase();
    }

    function parseSocials(value) {
        if (!value) return [];

        return value
            .split(",")
            .map(item => {
                const separator = item.indexOf(":");

                if (separator === -1) return null;

                const network = normalizeNetwork(
                    item.slice(0, separator)
                );

                const handle = item.slice(separator + 1).trim();

                if (!network || !handle) return null;

                // Confere se a plataforma possui um símbolo no SVG externo.
                if (!AVAILABLE_NETWORKS.has(network)) {
                    console.warn(
                        `[Social Overlay] Rede não encontrada: ${network}`
                    );

                    return null;
                }

                return {
                    network,
                    handle
                };
            })
            .filter(Boolean);
    }

    // TEMPO INDIVIDUAL POR REDE
    function parseDurations(value) {
        const durations = {};

        if (!value) return durations;

        value.split(",").forEach(item => {
            const separator = item.indexOf(":");

            if (separator === -1) return;

            const network = normalizeNetwork(
                item.slice(0, separator)
            );

            const duration = Number(
                item.slice(separator + 1)
            );

            if (
                network &&
                Number.isFinite(duration) &&
                duration >= 500
            ) {
                durations[network] = Math.min(duration, 120000);
            }
        });

        return durations;
    }

    const individualDurations = parseDurations(
        getParam("durations")
    );

    function getSocialDuration(social) {
        return individualDurations[social.network] ?? config.duration;
    }

    // ELEMENTOS HTML
    const container = document.getElementById("social-container");
    const baseTemplate = document.getElementById("base-template");
    const socialTemplate = document.getElementById("social-template");

    if (!container) {
        console.error(
            "[Social Overlay] #social-container não encontrado."
        );

        return;
    }

    if (!baseTemplate || !socialTemplate) {
        console.error(
            "[Social Overlay] Templates HTML não encontrados."
        );

        return;
    }

    // ESTRUTURA PRINCIPAL
    const base = baseTemplate.content.cloneNode(true);

    container.replaceChildren(base);

    const socialList = container.querySelector(".social-list");

    if (!socialList) {
        console.error(
            "[Social Overlay] .social-list não encontrado no template."
        );

        return;
    }

    // Clona o template uma única vez.
    const socialElement = socialTemplate.content
        .firstElementChild
        ?.cloneNode(true);

    if (!socialElement) {
        console.error(
            "[Social Overlay] Template de rede social inválido."
        );

        return;
    }

    socialElement.classList.add("social");

    socialList.appendChild(socialElement);

    // CONFIGURAÇÃO DAS REDES
    const socials = parseSocials(
        getParam("socials", DEFAULTS.socials)
    );

    if (!socials.length) {
        console.warn(
            "[Social Overlay] Nenhuma rede social válida configurada."
        );

        return;
    }

    // RENDERIZAÇÃO
    let previousNetworkClass = "";

    function renderSocial(social) {
        // Cria o SVG que referencia o símbolo externo.
        const icon = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg"
        );

        const use = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "use"
        );

        icon.classList.add("social-icon");

        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("aria-hidden", "true");
        icon.setAttribute("focusable", "false");

        // Os IDs correspondem diretamente aos símbolos do icons.svg.
        use.setAttribute(
            "href",
            `${ICONS_URL}#${social.network}`
        );

        icon.appendChild(use);

        // Cria o identificador sem interpretar HTML fornecido pela URL.
        const handle = document.createElement("span");

        handle.classList.add("social-handle");

        const prefix = social.handle.charAt(0);

        if (prefix === "@" || prefix === "/") {
            const element = document.createElement("i");

            element.classList.add("prefix");
            element.textContent = prefix;

            handle.append(
                element,
                document.createTextNode(social.handle.slice(1))
            );
        } else {
            handle.textContent = social.handle;
        }

        // Atualiza as classes personalizadas do template.
        if (previousNetworkClass) {
            socialElement.classList.remove(previousNetworkClass);
        }

        previousNetworkClass = `social-${social.network}`;

        socialElement.classList.add(previousNetworkClass);

        socialElement.replaceChildren(icon, handle);
    }

    // ATUALIZAÇÃO INDIVIDUAL DO ÍCONE
    function updateSocialIcon(social) {
        const icon = socialElement.querySelector(".social-icon");
        const use = icon?.querySelector("use");

        if (!icon || !use) {
            return null;
        }

        // Atualiza o símbolo sem recriar o SVG.
        use.setAttribute(
            "href",
            `${ICONS_URL}#${social.network}`
        );

        // Atualiza a classe responsável pela cor do ícone.
        if (previousNetworkClass) {
            socialElement.classList.remove(previousNetworkClass);
        }

        previousNetworkClass = `social-${social.network}`;

        socialElement.classList.add(previousNetworkClass);

        return icon;
    }

    // CONTROLE DAS ANIMAÇÕES
    function getAnimationDuration(element) {
        if (!element) return 0;

        const style = getComputedStyle(element);

        if (style.animationName === "none") {
            return 0;
        }

        function parseTimes(value) {
            return value.split(",").map(item => {
                item = item.trim();

                const time = parseFloat(item);

                if (!Number.isFinite(time)) {
                    return 0;
                }

                return item.endsWith("ms") ? time : time * 1000;
            });
        }

        const durations = parseTimes(style.animationDuration);
        const delays = parseTimes(style.animationDelay);

        return Math.max(
            0,
            ...durations.map((duration, index) => {
                const delay = delays[index % delays.length] || 0;

                return duration + delay;
            })
        );
    }

    function playAnimation(element, animation) {
        return new Promise(resolve => {
            if (!element || !animation) {
                resolve();
                return;
            }

            const classes = [
                "animate__animated",
                animation
            ];

            if (config.animationSpeed) {
                classes.push(config.animationSpeed);
            }

            // Remove as classes anteriores.
            element.classList.remove(...classes);

            // Reinicia a animação sem alterar o CSS.
            void element.offsetWidth;

            element.classList.add(...classes);

            const duration = getAnimationDuration(element);

            if (duration <= 0) {
                element.classList.remove(...classes);
                resolve();
                return;
            }

            setTimeout(() => {
                element.classList.remove(...classes);
                resolve();
            }, duration + 50);
        });
    }

    // ALTERNÂNCIA AUTOMÁTICA
    let currentIndex = 0;
    let cycleTimer = null;
    let isTransitioning = false;

    function scheduleNext() {
        clearTimeout(cycleTimer);

        if (socials.length < 2) return;

        const currentSocial = socials[currentIndex];

        cycleTimer = setTimeout(() => {
            const nextIndex = (
                currentIndex + 1
            ) % socials.length;

            showSocial(nextIndex);
        }, getSocialDuration(currentSocial));
    }

    // EXIBIÇÃO DA PRÓXIMA REDE

    async function showSocial(index) {
        if (isTransitioning) return;

        isTransitioning = true;

        clearTimeout(cycleTimer);

        const previousSocial = socials[currentIndex];
        const nextSocial = socials[index];

        // Compara os identificadores ignorando maiúsculas/minúsculas.
        const sameHandle = previousSocial &&
            normalizeHandle(previousSocial.handle) ===
            normalizeHandle(nextSocial.handle);

        try {
            // -------------------------------------------------
            // MESMO IDENTIFICADOR: ANIMA SOMENTE O ÍCONE
            // -------------------------------------------------

            const icon = sameHandle
                ? socialElement.querySelector(".social-icon")
                : null;

            if (sameHandle && icon) {
                // Saída somente do ícone.
                await playAnimation(
                    icon,
                    config.animationOut
                );

                // Troca somente o símbolo e a cor.
                updateSocialIcon(nextSocial);

                // Entrada somente do ícone.
                await playAnimation(
                    icon,
                    config.animationIn
                );

            } else {
                // -------------------------------------------------
                // IDENTIFICADOR DIFERENTE: ANIMA O ELEMENTO INTEIRO
                // -------------------------------------------------

                // Saída do ícone e do identificador.
                await playAnimation(
                    socialElement,
                    config.animationOut
                );

                // Atualiza o conteúdo completo.
                renderSocial(nextSocial);

                // Entrada do ícone e do identificador.
                await playAnimation(
                    socialElement,
                    config.animationIn
                );
            }

            currentIndex = index;

            socialElement.dataset.network = nextSocial.network;

        } catch (error) {
            console.error(
                "[Social Overlay] Erro durante a transição:",
                error
            );

            // Recupera a renderização caso ocorra algum erro.
            renderSocial(nextSocial);

            currentIndex = index;

            socialElement.dataset.network = nextSocial.network;

        } finally {
            // Nunca deixa o sistema bloqueado.
            isTransitioning = false;

            scheduleNext();
        }
    }

    // INICIALIZAÇÃO

    renderSocial(socials[0]);

    socialElement.dataset.network = socials[0].network;

    playAnimation(
        socialElement,
        config.animationIn
    ).then(scheduleNext);
})()