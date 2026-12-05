
// ==========================================
// COLLABNET GLOBAL AUTHENTICATION HELPER
// ==========================================

(function () {

    'use strict';

    // ==========================================
    // PAGE CONFIGURATION
    // ==========================================

    const LOGIN_PAGE = '/index.html';

    const PASSWORD_CHANGE_PAGE = '/change_password.html';

    const PUBLIC_PAGES = [
        '/',
        '/index.html'
    ];

    const ROLE_DESTINATIONS = {
        'admin': '/admin_dashboard.html',
        'extension director': '/admin_dashboard.html',
        'agency admin': '/lgu_dashboard.html',
        'lgu coordinator': '/lgu_dashboard.html',
        'lgu': '/lgu_dashboard.html',
        'student': '/student_dashboard.html',
        'dean': '/dean_select_department.html'
    };

    const PAGE_ROLES = {
        '/admin_dashboard.html': [
            'admin',
            'extension director'
        ],

        '/lgu_dashboard.html': [
            'agency admin',
            'lgu coordinator',
            'lgu'
        ],

        '/student_dashboard.html': [
            'student'
        ],

        '/dean_select_department.html': [
            'dean'
        ],

        '/dean_dashboard.html': [
            'dean'
        ],

        '/change_password.html': [
            'student'
        ]
    };


    // ==========================================
    // GET AUTHENTICATION TOKEN
    // ==========================================

    function getToken() {

        return localStorage.getItem('token');
    }


    // ==========================================
    // GET CURRENT USER
    // ==========================================

    function getUser() {

        try {

            const user = localStorage.getItem('user');

            return user ? JSON.parse(user) : null;

        } catch (error) {

            return null;
        }
    }


    // ==========================================
    // DECODE JWT PAYLOAD
    // ==========================================

    // Client-side decoding is used only for
    // navigation and session expiration checks.
    // The backend verifies the actual signature.

    function decodeToken(token) {

        if (!token || typeof token !== 'string') {

            return null;
        }

        try {

            const parts = token.split('.');

            if (parts.length !== 3) {

                return null;
            }

            let base64 = parts[1]
                .replace(/-/g, '+')
                .replace(/_/g, '/');

            base64 = base64.padEnd(
                Math.ceil(base64.length / 4) * 4,
                '='
            );

            const bytes = Uint8Array.from(
                atob(base64),
                character => character.charCodeAt(0)
            );

            return JSON.parse(
                new TextDecoder().decode(bytes)
            );

        } catch (error) {

            return null;
        }
    }


    // ==========================================
    // CHECK TOKEN EXPIRATION
    // ==========================================

    function isTokenExpired(token) {

        const decoded = decodeToken(token);

        if (
            !decoded ||
            typeof decoded.exp !== 'number' ||
            !Number.isFinite(decoded.exp)
        ) {

            return true;
        }

        return decoded.exp <= Date.now() / 1000;
    }


    // ==========================================
    // GET USER ROLE
    // ==========================================

    function getRole() {

        const decoded = decodeToken(getToken());

        if (!decoded || !decoded.role) {

            return '';
        }

        return String(decoded.role)
            .trim()
            .toLowerCase();
    }


    // ==========================================
    // CHECK MANDATORY PASSWORD CHANGE
    // ==========================================

    function mustChangePassword() {

        const decoded = decodeToken(getToken());

        return Boolean(
            decoded &&
            decoded.password_setup === true
        );
    }


    // ==========================================
    // CHECK AUTHENTICATION STATUS
    // ==========================================

    function isAuthenticated() {

        const token = getToken();

        return Boolean(
            token &&
            !isTokenExpired(token) &&
            Object.prototype.hasOwnProperty.call(
                ROLE_DESTINATIONS,
                getRole()
            )
        );
    }


    // ==========================================
    // CLEAR AUTHENTICATION DATA
    // ==========================================

    function clearAuthentication() {

        localStorage.removeItem('token');

        localStorage.removeItem('user');

        sessionStorage.removeItem(
            'dean_department_id'
        );

        sessionStorage.removeItem(
            'dean_department_name'
        );
    }


    // ==========================================
    // SAFE PAGE REDIRECTION
    // ==========================================

    function redirectTo(destination) {

        if (
            window.location.pathname !== destination
        ) {

            window.location.replace(destination);
        }
    }


    // ==========================================
    // LOGOUT
    // ==========================================

    function logout() {

        clearAuthentication();

        redirectTo(LOGIN_PAGE);
    }


    // ==========================================
    // GET CORRECT DASHBOARD
    // ==========================================

    function getDashboardUrl() {

        if (!isAuthenticated()) {

            return LOGIN_PAGE;
        }

        if (mustChangePassword()) {

            return PASSWORD_CHANGE_PAGE;
        }

        const role = getRole();

        return ROLE_DESTINATIONS[role] || LOGIN_PAGE;
    }


    // ==========================================
    // CHECK PUBLIC PAGE
    // ==========================================

    function isPublicPage(pathname) {

        if (PUBLIC_PAGES.includes(pathname)) {

            return true;
        }

        // Allow public certificate verification.

        if (
            pathname.startsWith('/verify-certificate/')
        ) {

            return true;
        }

        return false;
    }


    // ==========================================
    // GLOBAL PAGE AUTHENTICATION GUARD
    // ==========================================

    function protectPage() {

        const pathname = window.location.pathname;

        // Public pages do not require authentication.

        if (isPublicPage(pathname)) {

            return true;
        }

        // Reject missing or expired sessions.

        if (!isAuthenticated()) {

            logout();

            return false;
        }

        const role = getRole();

        // Mandatory password change takes priority
        // over normal dashboard access.

        if (mustChangePassword()) {

            if (role !== 'student') {

                logout();

                return false;
            }

            if (pathname !== PASSWORD_CHANGE_PAGE) {

                redirectTo(PASSWORD_CHANGE_PAGE);

                return false;
            }

            return true;
        }

        // Students who have already changed their
        // password cannot use the setup page.

        if (pathname === PASSWORD_CHANGE_PAGE) {

            redirectTo(getDashboardUrl());

            return false;
        }

        // Enforce role-based dashboard navigation.

        const allowedRoles = PAGE_ROLES[pathname];

        if (
            allowedRoles &&
            !allowedRoles.includes(role)
        ) {

            redirectTo(getDashboardUrl());

            return false;
        }

        return true;
    }


    // ==========================================
    // GLOBAL JWT FETCH WRAPPER
    // ==========================================

    // Preserves the existing authFetch(url, options)
    // interface used by CollabNet dashboards.

    window.authFetch = async function (
        url,
        options = {}
    ) {

        const requestUrl = new URL(
            url instanceof Request ? url.url : url,
            window.location.href
        );

        // Never send the CollabNet authentication
        // token to an external website.

        if (
            requestUrl.origin !== window.location.origin
        ) {

            throw new Error(
                'Authenticated requests must use the CollabNet server.'
            );
        }

        const token = getToken();

        // Prevent requests using expired sessions.

        if (!isAuthenticated()) {

            logout();

            return new Response(
                JSON.stringify({
                    success: false,
                    message: 'Your session has expired.'
                }),
                {
                    status: 401,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                }
            );
        }

        const isPasswordChangeRequest =

            requestUrl.pathname ===
            '/api/auth/change-password';

        // Block normal authenticated API requests
        // while password setup is required.

        if (
            mustChangePassword() &&
            !isPasswordChangeRequest
        ) {

            redirectTo(PASSWORD_CHANGE_PAGE);

            return new Response(
                JSON.stringify({
                    success: false,
                    message: 'Password change is required.',
                    must_change_password: true
                }),
                {
                    status: 403,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                }
            );
        }

        // Preserve existing custom request headers.

        const headers = new Headers(
            url instanceof Request
                ? url.headers
                : undefined
        );

        new Headers(options.headers || {})
            .forEach((value, key) => {

                headers.set(key, value);
            });

        headers.set(
            'Authorization',
            `Bearer ${token}`
        );

        const requestOptions = {
            ...options,
            headers: headers
        };

        // Send authenticated request.

        const response = await fetch(
            url,
            requestOptions
        );

        // ======================================
        // HANDLE UNAUTHORIZED RESPONSE
        // ======================================

        if (response.status === 401) {

            // An incorrect current password may
            // return 401 during password setup.

            if (
                isPasswordChangeRequest &&
                !isTokenExpired(token)
            ) {

                return response;
            }

            logout();

            return response;
        }

        // ======================================
        // HANDLE FORBIDDEN RESPONSE
        // ======================================

        if (response.status === 403) {

            let data = {};

            try {

                data = await response.clone().json();

            } catch (error) {

                // Response may not contain JSON.
            }

            const passwordRequired =

                data.must_change_password === true ||

                data.code === 'PASSWORD_CHANGE_REQUIRED' ||

                data.redirectUrl === PASSWORD_CHANGE_PAGE;

            if (passwordRequired) {

                // Obtain a fresh setup token if the
                // Dean reset an active student's password.

                if (!mustChangePassword()) {

                    logout();

                } else {

                    redirectTo(PASSWORD_CHANGE_PAGE);
                }

                return response;
            }

            // Preserve the original helper's behavior
            // for other forbidden protected requests.

            logout();

            return response;
        }

        return response;
    };


    // ==========================================
    // SESSION EXPIRATION MONITOR
    // ==========================================

    function checkSession() {

        if (
            isPublicPage(window.location.pathname)
        ) {

            return;
        }

        if (!isAuthenticated()) {

            logout();
        }
    }


    // ==========================================
    // EXPOSE AUTHENTICATION UTILITIES
    // ==========================================

    window.CollabNetAuth = Object.freeze({

        getToken,

        getUser,

        getRole,

        decodeToken,

        isTokenExpired,

        isAuthenticated,

        mustChangePassword,

        getDashboardUrl,

        clearAuthentication,

        protectPage,

        logout
    });


    // ==========================================
    // INITIALIZE PAGE PROTECTION
    // ==========================================

    function initializeAuthentication() {

        const allowed = protectPage();

        if (!allowed) {

            return;
        }

        if (
            !isPublicPage(window.location.pathname)
        ) {

            // Check session expiration every 30 seconds.

            window.setInterval(
                checkSession,
                30000
            );
        }
    }


    // Support scripts loaded before or after
    // DOMContentLoaded.

    if (document.readyState === 'loading') {

        document.addEventListener(
            'DOMContentLoaded',
            initializeAuthentication
        );

    } else {

        initializeAuthentication();
    }


    // ==========================================
    // HANDLE BROWSER BACK / FORWARD NAVIGATION
    // ==========================================

    window.addEventListener(
        'pageshow',
        protectPage
    );


    // ==========================================
    // CHECK SESSION WHEN RETURNING TO THE TAB
    // ==========================================

    document.addEventListener(
        'visibilitychange',
        () => {

            if (!document.hidden) {

                protectPage();
            }
        }
    );


    // ==========================================
    // SYNCHRONIZE AUTHENTICATION BETWEEN TABS
    // ==========================================

    window.addEventListener(
        'storage',
        event => {

            if (
                event.key === 'token' ||
                event.key === 'user' ||
                event.key === null
            ) {

                protectPage();
            }
        }
    );

})();
