// ======================================================
// COLLABNET GLOBAL ALERT AND CONFIRMATION MODALS
// File: public/assets/js/modal-alert.js
// ======================================================

(function () {
    'use strict';

    const queue = [];
    let isShowing = false;

    const themes = {
        success: {
            title: 'Success',
            icon: 'bi-check-circle-fill',
            color: '#198754',
            background: '#e8f5e9',
            button: 'btn-success'
        },
        danger: {
            title: 'Action Required',
            icon: 'bi-x-circle-fill',
            color: '#dc3545',
            background: '#fce8e8',
            button: 'btn-danger'
        },
        warning: {
            title: 'Please Confirm',
            icon: 'bi-exclamation-triangle-fill',
            color: '#d97706',
            background: '#fff4dc',
            button: 'btn-warning'
        },
        info: {
            title: 'CollabNet Notice',
            icon: 'bi-info-circle-fill',
            color: '#0d6efd',
            background: '#e7f1ff',
            button: 'btn-primary'
        },
        logout: {
            title: 'Confirm Logout',
            icon: 'bi-box-arrow-right',
            color: '#dc3545',
            background: '#fce8e8',
            button: 'btn-danger'
        }
    };

    // Automatically detect alert type.

    function detectType(message) {
        const text = String(message || '').toLowerCase();

        if (
            /error|failed|invalid|unable|exceeds|denied|incorrect|duplicate|already exists|unsuccessful/.test(text)
        ) {
            return 'danger';
        }

        if (
            /warning|required|please select|please complete/.test(text)
        ) {
            return 'warning';
        }

        if (
            /success|submitted|approved|logged|completed|verified/.test(text)
        ) {
            return 'success';
        }

        return 'info';
    }

    // Install modal styling.

    function installStyles() {
        if (document.getElementById('cnPopupStyles')) {
            return;
        }

        const style = document.createElement('style');

        style.id = 'cnPopupStyles';

        style.textContent = `
            #cnGlobalPopup {
                border: 0;
                border-radius: 20px;
                padding: 0;
                width: calc(100% - 32px);
                max-width: 440px;
                background: #ffffff;
                color: #1e293b;
                box-shadow: 0 24px 80px rgba(15, 23, 42, .25);
                font-family: 'Inter', sans-serif;
                overflow: auto;
                max-height: calc(100% - 32px);
            }

            #cnGlobalPopup[open] {
                animation: cnPopupEnter .22s ease-out;
            }

            #cnGlobalPopup::backdrop {
                background: rgba(15, 23, 42, .58);
                backdrop-filter: blur(3px);
            }

            .cn-popup-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 20px 24px 0;
            }

            .cn-popup-brand {
                color: #0d6efd;
                font-size: .85rem;
                font-weight: 800;
            }

            .cn-popup-close {
                border: 0;
                background: #f1f5f9;
                color: #64748b;
                border-radius: 50%;
                width: 30px;
                height: 30px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
            }

            .cn-popup-close:hover {
                background: #e2e8f0;
                color: #1e293b;
            }

            .cn-popup-body {
                text-align: center;
                padding: 20px 28px 24px;
            }

            .cn-popup-icon {
                width: 80px;
                height: 80px;
                border-radius: 50%;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                font-size: 2.2rem;
                margin-bottom: 18px;
            }

            .cn-popup-title {
                font-family: 'Plus Jakarta Sans', sans-serif;
                font-size: 1.25rem;
                font-weight: 800;
                color: #1e293b;
                margin-bottom: 10px;
            }

            .cn-popup-message {
                color: #64748b;
                font-size: .86rem;
                line-height: 1.7;
                white-space: pre-line;
                overflow-wrap: anywhere;
                margin-bottom: 0;
            }

            .cn-popup-footer {
                display: flex;
                gap: 10px;
                padding: 0 24px 26px;
            }

            .cn-popup-footer .btn {
                flex: 1;
                min-height: 43px;
                border-radius: 10px;
                font-size: .83rem;
                font-weight: 700;
                transition: all .2s ease;
            }

            .cn-popup-footer .btn:hover {
                transform: translateY(-1px);
            }

            @keyframes cnPopupEnter {
                from {
                    opacity: 0;
                    transform: translateY(12px) scale(.96);
                }

                to {
                    opacity: 1;
                    transform: translateY(0) scale(1);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                #cnGlobalPopup[open] {
                    animation: none;
                }

                .cn-popup-footer .btn {
                    transition: none;
                }
            }
        `;

        document.head.appendChild(style);
    }

    // Create the reusable modal.

    function ensureModal() {
        let modal = document.getElementById('cnGlobalPopup');

        if (modal) return modal;

        installStyles();

        modal = document.createElement('dialog');

        modal.id = 'cnGlobalPopup';

        modal.setAttribute(
            'aria-labelledby',
            'cnPopupTitle'
        );

        modal.setAttribute(
            'aria-describedby',
            'cnPopupMessage'
        );

        modal.innerHTML = `
            <div class="cn-popup-header">

                <div class="cn-popup-brand">
                    <i class="bi bi-diagram-3-fill me-1"></i>
                    CollabNet
                </div>

                <button type="button"
                        id="cnPopupClose"
                        class="cn-popup-close"
                        aria-label="Close">

                    <i class="bi bi-x-lg"></i>

                </button>

            </div>

            <div class="cn-popup-body">

                <div id="cnPopupIconWrap"
                     class="cn-popup-icon">

                    <i id="cnPopupIcon"
                       class="bi bi-info-circle-fill"
                       aria-hidden="true">
                    </i>

                </div>

                <h5 id="cnPopupTitle"
                    class="cn-popup-title">

                    CollabNet Notice

                </h5>

                <p id="cnPopupMessage"
                   class="cn-popup-message">
                </p>

            </div>

            <div class="cn-popup-footer">

                <button type="button"
                        id="cnPopupCancel"
                        class="btn btn-outline-secondary">

                    Cancel

                </button>

                <button type="button"
                        id="cnPopupConfirm"
                        class="btn btn-primary">

                    OK

                </button>

            </div>
        `;

        document.body.appendChild(modal);

        return modal;
    }

    // Display the next queued modal.

    function processQueue() {
        if (isShowing || queue.length === 0) {
            return;
        }

        if (!document.body) {
            document.addEventListener(
                'DOMContentLoaded',
                processQueue,
                { once: true }
            );

            return;
        }

        const item = queue.shift();
        const modal = ensureModal();

        const type = item.type || detectType(item.message);
        const theme = themes[type] || themes.info;

        const iconWrap =
            document.getElementById('cnPopupIconWrap');

        const icon =
            document.getElementById('cnPopupIcon');

        const title =
            document.getElementById('cnPopupTitle');

        const message =
            document.getElementById('cnPopupMessage');

        const confirmBtn =
            document.getElementById('cnPopupConfirm');

        const cancelBtn =
            document.getElementById('cnPopupCancel');

        const closeBtn =
            document.getElementById('cnPopupClose');

        const previousFocus = document.activeElement;

        let result = false;

        isShowing = true;

        iconWrap.style.background = theme.background;
        iconWrap.style.color = theme.color;

        icon.className = `bi ${theme.icon}`;

        title.textContent =
            item.title || theme.title;

        message.textContent =
            String(item.message || '');

        confirmBtn.className =
            `btn ${theme.button}`;

        confirmBtn.textContent =
            item.confirmText ||
            (item.confirmation ? 'Confirm' : 'OK');

        cancelBtn.textContent =
            item.cancelText || 'Cancel';

        cancelBtn.classList.toggle(
            'd-none',
            !item.confirmation
        );

        function finish(confirmed) {
            result = confirmed;

            if (modal.open) {
                modal.close();
            }
        }

        confirmBtn.onclick = () => finish(true);

        cancelBtn.onclick = () => finish(false);

        closeBtn.onclick = () => finish(false);

        modal.oncancel = event => {
            event.preventDefault();
            finish(false);
        };

        modal.onclose = () => {
            modal.onclose = null;
            isShowing = false;

            if (
                previousFocus &&
                previousFocus.isConnected &&
                typeof previousFocus.focus === 'function'
            ) {
                previousFocus.focus();
            }

            try {
                if (typeof item.resolve === 'function') {
                    item.resolve(result);
                }

                if (typeof item.onClose === 'function') {
                    item.onClose();
                }
            } finally {
                processQueue();
            }
        };

        modal.showModal();

        if (item.confirmation) {
            cancelBtn.focus();
        } else {
            confirmBtn.focus();
        }
    }

    // Existing alert interface.
    // Preserves compatibility with other CollabNet pages.

    window.showPopupModal = function (
        message,
        onClose = null,
        options = {}
    ) {
        queue.push({
            message,
            onClose,
            type: options.type,
            title: options.title,
            confirmText: options.confirmText,
            confirmation: false
        });

        processQueue();
    };

    // New confirmation interface.

    window.showConfirmModal = function (
        message,
        options = {}
    ) {
        return new Promise(resolve => {
            queue.push({
                message,
                title: options.title,
                type: options.type || 'warning',
                confirmText: options.confirmText || 'Confirm',
                cancelText: options.cancelText || 'Cancel',
                confirmation: true,
                resolve
            });

            processQueue();
        });
    };

    // Replace native alert pop-ups.

    window.alert = function (message) {
        window.showPopupModal(message);
    };

})();