// server.js

require('dotenv').config();

const express = require('express');
const session = require('express-session');
const path = require('path');
const pool = require('./db');

const db = pool;

// ==========================================
// IMPORT API ROUTES
// ==========================================

const authRoutes = require('./routes/auth');
const studentRoutes = require('./routes/student');
const adminRoutes = require('./routes/admin');
const lguRoutes = require('./routes/lgu');
const partnershipsRoutes = require('./routes/partnerships');

// NEW: Dean API Routes
const deanRoutes = require('./routes/dean');

// ==========================================
// INITIALIZE EXPRESS APPLICATION
// ==========================================

const app = express();

// ==========================================
// ENVIRONMENT CONFIGURATION
// ==========================================

const SESSION_SECRET =
    process.env.SESSION_SECRET ||
    process.env.JWT_SECRET;

if (!SESSION_SECRET) {
    throw new Error(
        'SESSION_SECRET or JWT_SECRET must be configured.'
    );
}

const isProduction =
    process.env.NODE_ENV === 'production';

// Support HTTPS behind Render's reverse proxy.
if (isProduction) {
    app.set('trust proxy', 1);
}

// ==========================================
// REQUEST BODY CONFIGURATION
// ==========================================

// Allow up to 20MB binary uploads encoded
// as Base64 JSON (~27MB payload).

app.use(express.json({
    limit: '35mb'
}));

app.use(express.urlencoded({
    extended: true,
    limit: '35mb'
}));

// ==========================================
// SESSION CONFIGURATION
// ==========================================

app.use(session({
    secret: SESSION_SECRET,

    resave: false,

    saveUninitialized: false,

    cookie: {
        secure: isProduction,
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000
    }
}));

// ==========================================
// SESSION NORMALIZATION MIDDLEWARE
// ==========================================

app.use((req, res, next) => {

    if (req.session && req.session.user) {

        req.session.user_id =
            req.session.user.user_id;

        req.session.full_name =
            req.session.user.full_name;

        req.session.role =
            req.session.user.role;

        req.session.email =
            req.session.user.email;
    }

    next();
});

// ==========================================
// STATIC FILE CONFIGURATION
// ==========================================

app.use(
    express.static(
        path.join(__dirname, 'assets')
    )
);

app.use(
    express.static(
        path.join(__dirname, 'public')
    )
);

// ==========================================
// REGISTER API ROUTES
// ==========================================

// Authentication
app.use('/api/auth', authRoutes);

// Student Volunteer
app.use('/api/student', studentRoutes);

// OLLCF Extension Administrator
app.use('/api/admin', adminRoutes);

// LGU Coordinator / Agency Admin
app.use('/api/lgu', lguRoutes);

// Partnership Management
app.use('/api/partnerships', partnershipsRoutes);

// NEW: Dean Account Management
app.use('/api/dean', deanRoutes);

// ==========================================
// DATABASE HEALTH CHECK
// ==========================================

app.get('/api/health', async (req, res) => {

    try {

        const result = await pool.query(
            'SELECT NOW()'
        );

        res.json({
            status: 'OK',
            dbTime: result.rows[0].now
        });

    } catch (err) {

        console.error(
            'Database Health Check Error:',
            err.message
        );

        res.status(500).json({
            status: 'ERROR',
            message: 'Database connection unavailable.'
        });
    }
});

// ==========================================
// CERTIFICATE VERIFICATION PAGE
// ==========================================

// Clean route handler for certificate
// verification through QR scanning.

app.get('/verify-certificate/:cert_no', (req, res) => {

    res.sendFile(
        path.join(
            __dirname,
            'public',
            'verify-certificate.html'
        )
    );
});

// ==========================================
// PUBLIC CERTIFICATE VERIFICATION API
// ==========================================

app.get(
    '/api/public/verify-certificate/:cert_no',
    async (req, res) => {

        const { cert_no } = req.params;

        if (!cert_no) {

            return res.status(400).json({
                success: false,
                valid: false,
                message:
                    'Certificate reference number is required.'
            });
        }

        try {

            const numericMatch =
                cert_no.match(/\d+$/);

            const extractedId = numericMatch
                ? parseInt(numericMatch[0], 10)
                : 0;

            const query = `
                SELECT
                    p.participant_id,
                    p.hours_rendered,
                    p.target_reached,
                    p.early_out_reason,
                    u.full_name AS student_name,
                    u.course,
                    u.student_id,
                    a.title AS activity_title,
                    a.location,
                    a.target_date,
                    a.estimated_hours
                FROM activity_participants p
                JOIN users u
                    ON p.user_id = u.user_id
                JOIN programs_activities a
                    ON p.activity_id = a.activity_id
                WHERE p.participant_id = $1
                   OR p.participant_id::text = $2
            `;

            const result = await db.query(
                query,
                [extractedId, cert_no]
            );

            if (result.rows.length === 0) {

                return res.status(404).json({
                    success: false,
                    valid: false,
                    message:
                        'Invalid Certificate Number. ' +
                        'No matching record found in CollabNet database.'
                });
            }

            const record = result.rows[0];

            const rendered = parseFloat(
                record.hours_rendered || 0
            );

            const target = parseFloat(
                record.estimated_hours || 0
            );

            const isCompleted =
                record.target_reached === true ||
                rendered >= target;

            if (
                !isCompleted &&
                record.early_out_reason
            ) {

                return res.status(400).json({
                    success: false,
                    valid: false,
                    message:
                        'Certificate is invalid: Student timed out early ' +
                        'and is marked ineligible.'
                });
            }

            const formattedCertNo =
                `CERT-2026-${record.participant_id
                    .toString()
                    .padStart(5, '0')}`;

            return res.json({

                success: true,

                valid: true,

                certificate: {

                    certNo: formattedCertNo,

                    studentName:
                        record.student_name,

                    course:
                        record.course,

                    studentId:
                        record.student_id,

                    activityTitle:
                        record.activity_title,

                    department:
                        'LGU Vinzons',

                    location:
                        record.location ||
                        'Vinzons, Camarines Norte',

                    targetDate:
                        record.target_date
                            ? new Date(record.target_date)
                                .toISOString()
                                .split('T')[0]
                            : 'N/A',

                    hoursRendered:
                        parseFloat(
                            record.hours_rendered ||
                            record.estimated_hours ||
                            0
                        )
                }
            });

        } catch (err) {

            console.error(
                'QR Verification Server Error:',
                err
            );

            return res.status(500).json({
                success: false,
                valid: false,
                message:
                    'Unable to verify certificate. Please try again.'
            });
        }
    }
);

// ==========================================
// UNKNOWN API ROUTE HANDLER
// ==========================================

app.use('/api', (req, res) => {

    return res.status(404).json({
        success: false,
        message: 'API endpoint not found.'
    });
});

// ==========================================
// GLOBAL ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {

    console.error(
        'Global Server Error:',
        err
    );

    if (res.headersSent) {
        return next(err);
    }

    if (err.type === 'entity.too.large') {

        return res.status(413).json({
            success: false,
            message:
                'Uploaded file or request exceeds the allowed size.'
        });
    }

    if (err.type === 'entity.parse.failed') {

        return res.status(400).json({
            success: false,
            message: 'Invalid request data.'
        });
    }

    return res.status(500).json({
        success: false,
        message:
            'An unexpected server error occurred.'
    });
});

// ==========================================
// START COLLABNET SERVER
// ==========================================

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {

    console.log('====================================');
    console.log('     COLLABNET SERVER STARTED');
    console.log('====================================');

    console.log(
        `Server: http://localhost:${PORT}`
    );

    console.log(
        `Environment: ${process.env.NODE_ENV || 'development'}`
    );

    console.log('Registered API Modules:');
    console.log(' - Authentication');
    console.log(' - Student Volunteer');
    console.log(' - Extension Administrator');
    console.log(' - LGU Coordinator');
    console.log(' - Partnership Management');
    console.log(' - Dean Account Management');

    console.log('====================================');
});