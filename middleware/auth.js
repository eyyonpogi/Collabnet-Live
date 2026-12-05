const jwt = require('jsonwebtoken');
const pool = require('../db');

// ==========================================
// JWT CONFIGURATION
// ==========================================

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
    throw new Error(
        'JWT_SECRET is missing from environment variables.'
    );
}

// ==========================================
// VERIFY AUTHENTICATION TOKEN
// ==========================================

const verifyToken = async (req, res, next) => {

    // 1. Inspect Authorization Header first.
    const authHeader =
        req.headers['authorization'] ||
        req.headers['Authorization'];

    let token = null;

    if (authHeader && typeof authHeader === 'string') {
        const parts = authHeader.split(' ');

        if (
            parts.length === 2 &&
            parts[0] === 'Bearer'
        ) {
            token = parts[1];
        }
    }

    // 2. Preserve query parameter authentication
    // for existing direct-link file downloads.
    if (
        !token &&
        req.method === 'GET' &&
        req.query &&
        typeof req.query.token === 'string'
    ) {
        token = req.query.token;
    }

    // 3. Reject requests without a token.
    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Access denied. No token provided.'
        });
    }

    let decoded;

    // 4. Verify JWT signature and expiration.
    try {
        decoded = jwt.verify(token, JWT_SECRET, {
            algorithms: ['HS256']
        });

        if (!decoded.user_id) {
            return res.status(401).json({
                success: false,
                message: 'Invalid account session.'
            });
        }

    } catch (err) {
        console.error(
            'JWT Verification Failed:',
            err.message
        );

        return res.status(401).json({
            success: false,
            message: 'Invalid or expired session token.'
        });
    }

    // 5. Retrieve the latest account information.
    try {
        const { rows } = await pool.query(
            `
            SELECT
                user_id,
                full_name,
                email,
                role,
                agency_id,
                student_id,
                course,
                year_level,
                is_verified,
                verification_status,
                must_change_password,
                password_changed_at
            FROM public.users
            WHERE user_id = $1
            `,
            [decoded.user_id]
        );

        // Reject deleted or nonexistent accounts.
        if (rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'Account no longer exists.'
            });
        }

        const user = rows[0];

        // ==========================================
        // INVALIDATE OLD PASSWORD SETUP SESSIONS
        // ==========================================

        if (
            decoded.password_setup === true &&
            user.must_change_password !== true
        ) {
            return res.status(401).json({
                success: false,
                message:
                    'Temporary password session has expired. ' +
                    'Please log in using your new password.'
            });
        }

        // ==========================================
        // CHECK PASSWORD CHANGE TIMESTAMP
        // ==========================================

        if (user.password_changed_at) {

            const passwordChangedAt = Math.floor(
                new Date(
                    user.password_changed_at
                ).getTime() / 1000
            );

            if (
                !decoded.iat ||
                decoded.iat < passwordChangedAt
            ) {
                return res.status(401).json({
                    success: false,
                    message:
                        'Your password has changed. ' +
                        'Please log in again.'
                });
            }
        }

        // ==========================================
        // STUDENT VERIFICATION
        // ==========================================

        if (
            user.role === 'Student' &&
            (
                user.is_verified === false ||
                user.is_verified === 'false'
            )
        ) {
            return res.status(403).json({
                success: false,
                code: 'ACCOUNT_NOT_VERIFIED',
                message:
                    'Your student account is pending ' +
                    'official enrollment verification.'
            });
        }

        // ==========================================
        // MANDATORY PASSWORD CHANGE
        // ==========================================

        if (user.must_change_password === true) {

            return res.status(403).json({
                success: false,
                code: 'PASSWORD_CHANGE_REQUIRED',
                message:
                    'You must change your temporary ' +
                    'password before accessing the system.',
                redirectUrl: '/change_password.html'
            });
        }

        // ==========================================
        // VALIDATE ACCOUNT ROLE
        // ==========================================

        const allowedRoles = [
            'Admin',
            'Extension Director',
            'Agency Admin',
            'LGU Coordinator',
            'LGU',
            'Student',
            'Dean'
        ];

        if (!allowedRoles.includes(user.role)) {
            return res.status(403).json({
                success: false,
                message: 'Unrecognized account role.'
            });
        }

        // ==========================================
        // ATTACH AUTHENTICATED USER
        // ==========================================

        // Preserve existing JWT properties while using
        // the latest account information from the database.
        req.user = {
            ...decoded,
            ...user
        };

        next();

    } catch (err) {

        console.error(
            'Authentication Database Error:',
            err.message
        );

        return res.status(500).json({
            success: false,
            message:
                'Unable to verify your account. ' +
                'Please try again.'
        });
    }
};

// ==========================================
// AUTHENTICATION ALIAS
// ==========================================

const requireAuth = verifyToken;

// ==========================================
// ROLE-BASED ACCESS CONTROL
// ==========================================

const requireRole = (role) => {

    return (req, res, next) => {

        if (
            !req.user ||
            (req.user.role || '').toLowerCase() !==
            role.toLowerCase()
        ) {
            return res.status(403).json({
                success: false,
                message:
                    `Access denied. Authorized ${role} access required.`
            });
        }

        next();
    };
};

// ==========================================
// EXPORT MIDDLEWARE
// ==========================================

module.exports = {
    verifyToken,
    requireAuth,
    requireRole
};