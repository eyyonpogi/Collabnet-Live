
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const pool = require('../db');
const { requireAuth } = require('../middleware/auth');

// ==========================================
// LGU API SECURITY
// ==========================================

router.use(requireAuth, (req, res, next) => {
    const role = String(req.user?.role || '')
        .trim()
        .toLowerCase();

    const allowedRoles = [
        'agency admin',
        'lgu coordinator',
        'lgu'
    ];

    if (!allowedRoles.includes(role)) {
        return res.status(403).json({
            success: false,
            error: 'Access denied. LGU privileges are required.'
        });
    }

    next();
});

// ==========================================
// ROTATING ATTENDANCE PIN CONFIGURATION
// ==========================================

const PIN_SECRET = process.env.JWT_SECRET;

if (!PIN_SECRET) {
    throw new Error(
        'JWT_SECRET is required for attendance PIN generation.'
    );
}

function generateRotatingPin(activityId, type) {
    const timeStep = Math.floor(Date.now() / 30000);

    const hmac = crypto
        .createHmac('sha256', PIN_SECRET)
        .update(`${activityId}:${type}:${timeStep}`)
        .digest('hex');

    const num =
        parseInt(hmac.substring(0, 8), 16) % 10000;

    return num.toString().padStart(4, '0');
}

// ==========================================
// 1. LGU DASHBOARD
// ==========================================

router.get('/dashboard', async (req, res) => {
    const selectedActId =
        parseInt(req.query.act_id, 10) || 0;

    try {
        const deptCountRes = await pool.query(`
            SELECT COUNT(*) AS total
            FROM lgu_departments
        `);

        const pendingRes = await pool.query(`
            SELECT COUNT(*) AS total
            FROM programs_activities
            WHERE status = 'Pending'
        `);

        const approvedRes = await pool.query(`
            SELECT COUNT(*) AS total
            FROM programs_activities
            WHERE status = 'Approved'
        `);

        const volunteersRes = await pool.query(`
            SELECT COUNT(*) AS total
            FROM activity_participants
            WHERE status IN ('Joined', 'Completed')
        `);

        const approvedActivitiesQuery = `
            SELECT
                p.activity_id,
                p.title,
                p.target_course,
                p.location,
                p.target_date,
                p.previous_target_date,
                p.reschedule_reason,
                p.rescheduled_at,
                p.estimated_hours,
                p.max_volunteers,
                p.status,
                p.proposal_doc_name,
                (p.proposal_doc IS NOT NULL) AS has_attachment,
                d.dept_name,
                (
                    SELECT COUNT(*)
                    FROM activity_participants ap
                    WHERE ap.activity_id = p.activity_id
                ) AS total_joined
            FROM programs_activities p
            LEFT JOIN lgu_departments d
                ON p.dept_id = d.dept_id
            WHERE p.status = 'Approved'
            ORDER BY p.activity_id DESC
            LIMIT 5
        `;

        const approvedActivities =
            await pool.query(approvedActivitiesQuery);

        let studentLogs = [];

        if (selectedActId > 0) {
            const logsQuery = `
                SELECT
                    u.full_name,
                    u.student_id,
                    u.email,
                    COALESCE(ap.time_in, ap.time_in_at)
                        AS formatted_time_in,
                    COALESCE(ap.time_out, ap.time_out_at)
                        AS formatted_time_out,
                    ap.hours_rendered,
                    ap.target_reached,
                    ap.status AS volunteer_status,
                    pa.estimated_hours AS target_hours
                FROM activity_participants ap
                JOIN users u
                    ON ap.user_id = u.user_id
                JOIN programs_activities pa
                    ON ap.activity_id = pa.activity_id
                WHERE ap.activity_id = $1
                ORDER BY u.full_name ASC
            `;

            const logsRes = await pool.query(
                logsQuery,
                [selectedActId]
            );

            studentLogs = logsRes.rows;
        }

        res.json({
            success: true,
            stats: {
                totalDepartments: parseInt(
                    deptCountRes.rows[0].total, 10
                ),
                totalPendingProposals: parseInt(
                    pendingRes.rows[0].total, 10
                ),
                totalApprovedActivities: parseInt(
                    approvedRes.rows[0].total, 10
                ),
                totalVolunteers: parseInt(
                    volunteersRes.rows[0].total, 10
                )
            },
            approvedActivities: approvedActivities.rows,
            inspectedLogs: studentLogs
        });

    } catch (err) {
        console.error('LGU Dashboard Error:', err);

        res.status(500).json({
            error: 'Failed to load LGU operational dashboard.'
        });
    }
});

// ==========================================
// 2. FETCH ALL EXTENSION ACTIVITIES
// ==========================================

router.get('/activities', async (req, res) => {
    const { status } = req.query;

    try {
        let query = `
            SELECT
                p.activity_id,
                p.title,
                p.description,
                p.target_course,
                p.location,
                p.target_date,
                p.previous_target_date,
                p.reschedule_reason,
                p.rescheduled_at,
                p.estimated_hours,
                p.max_volunteers,
                p.status,
                p.rejection_reason,
                p.proposal_doc_name,
                (p.proposal_doc IS NOT NULL) AS has_attachment,
                d.dept_name,
                (
                    SELECT COUNT(*)
                    FROM activity_participants ap
                    WHERE ap.activity_id = p.activity_id
                ) AS total_joined
            FROM programs_activities p
            LEFT JOIN lgu_departments d
                ON p.dept_id = d.dept_id
        `;

        const params = [];

        if (status && status !== 'All') {
            query += ' WHERE p.status = $1';
            params.push(status);
        }

        query += ' ORDER BY p.activity_id DESC';

        const { rows } = await pool.query(query, params);

        res.json({
            success: true,
            activities: rows
        });

    } catch (err) {
        console.error('Fetch LGU Activities Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve extension activities.'
        });
    }
});

// ==========================================
// VIEW ACTIVITY PROPOSAL ATTACHMENT
// ==========================================

router.get('/activities/:activityId/attachment', async (req, res) => {
    const activityId = Number(req.params.activityId);

    if (
        !Number.isSafeInteger(activityId) ||
        activityId <= 0 ||
        activityId > 2147483647
    ) {
        return res.status(400).json({
            error: 'Invalid activity ID.'
        });
    }

    try {
        const result = await pool.query(`
            SELECT title, proposal_doc, proposal_doc_name
            FROM programs_activities
            WHERE activity_id = $1
        `, [activityId]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Activity not found.'
            });
        }

        const row = result.rows[0];

        if (!row.proposal_doc) {
            return res.status(404).json({
                error: 'No attachment uploaded for this activity.'
            });
        }

        res.json({
            success: true,
            title: row.title,
            proposal_doc: row.proposal_doc,
            proposal_doc_name:
                row.proposal_doc_name ||
                'Activity_Proposal_Attachment'
        });

    } catch (err) {
        console.error('Fetch Activity Attachment Error:', err);

        res.status(500).json({
            error: 'Failed to load attachment.'
        });
    }
});

// ==========================================
// RESCHEDULE EXTENSION ACTIVITY
// ==========================================

router.put('/activities/:activityId/reschedule', async (req, res) => {
    const activityId = Number(req.params.activityId);

    const {
        new_target_date,
        reschedule_reason
    } = req.body || {};

    const userId = req.user.user_id;

    if (
        !Number.isSafeInteger(activityId) ||
        activityId <= 0 ||
        activityId > 2147483647 ||
        !new_target_date
    ) {
        return res.status(400).json({
            error: 'Activity ID and new target date are required.'
        });
    }

    try {
        const existingRes = await pool.query(`
            SELECT activity_id, title, target_date, status
            FROM programs_activities
            WHERE activity_id = $1
        `, [activityId]);

        if (existingRes.rows.length === 0) {
            return res.status(404).json({
                error: 'Activity not found.'
            });
        }

        const act = existingRes.rows[0];

        if (!['Approved', 'Pending'].includes(act.status)) {
            return res.status(400).json({
                error: `Cannot reschedule an activity with status '${act.status}'.`
            });
        }

        const oldDateStr = act.target_date
            ? new Date(act.target_date).toISOString().split('T')[0]
            : 'N/A';

        if (oldDateStr === new_target_date) {
            return res.status(400).json({
                error: 'New target date must be different from the current scheduled date.'
            });
        }

        const cleanReason =
            typeof reschedule_reason === 'string' &&
            reschedule_reason.trim() !== ''
                ? reschedule_reason.trim()
                : null;

        await pool.query(`
            UPDATE programs_activities
            SET previous_target_date = target_date,
                target_date = $1,
                reschedule_reason = $2,
                rescheduled_at = CURRENT_TIMESTAMP
            WHERE activity_id = $3
        `, [new_target_date, cleanReason, activityId]);

        const coordinatorName =
            req.user.full_name || 'LGU Coordinator';

        let logText =
            `LGU (${coordinatorName}) rescheduled '${act.title}' from ${oldDateStr} to ${new_target_date}`;

        if (cleanReason) {
            logText += `. Reason: ${cleanReason}`;
        }

        await pool.query(`
            INSERT INTO activity_logs
                (activity_id, user_id, action_taken)
            VALUES ($1, $2, $3)
        `, [activityId, userId, logText]);

        res.json({
            success: true,
            message: `Activity '${act.title}' rescheduled from ${oldDateStr} to ${new_target_date}.`
        });

    } catch (err) {
        console.error('LGU Reschedule Activity Error:', err);

        res.status(500).json({
            error: 'Failed to reschedule activity.'
        });
    }
});

// ==========================================
// 3. SUBMIT ACTIVITY PROPOSAL
// ==========================================

function cleanText(value) {
    return typeof value === 'string'
        ? value.trim()
        : '';
}

const handleProposeActivity = async (req, res) => {
    const body = req.body || {};

    const title = cleanText(body.title);

    const dept_id = body.dept_id
        ? parseInt(body.dept_id, 10)
        : null;

    const target_course = cleanText(body.target_course);
    const location = cleanText(body.location);

    const max_volunteers =
        parseInt(body.max_volunteers, 10) || 0;

    const estimated_hours =
        parseInt(body.estimated_hours, 10) || 0;

    const target_date = cleanText(body.target_date);
    const description = cleanText(body.description);

    const agency_id = body.agency_id
        ? parseInt(body.agency_id, 10)
        : null;

    const lifespan_days = body.lifespan_days
        ? parseInt(body.lifespan_days, 10)
        : 14;

    const proposal_doc = body.proposal_doc || null;

    const proposal_doc_name =
        cleanText(body.proposal_doc_name) || null;

    const status = 'Pending';

    if (!title || !target_date || !target_course) {
        return res.status(400).json({
            error: 'Title, Target Date, and Required Course are required fields.'
        });
    }

    if (
        !Number.isInteger(lifespan_days) ||
        lifespan_days <= 0
    ) {
        return res.status(400).json({
            error: 'Proposal validity lifespan must be a positive number.'
        });
    }

    if (max_volunteers < 0 || estimated_hours < 0) {
        return res.status(400).json({
            error: 'Volunteer capacity and estimated hours cannot be negative.'
        });
    }

    try {
        const expires_at = new Date();

        expires_at.setDate(
            expires_at.getDate() + lifespan_days
        );

        const insert_sql = `
            INSERT INTO programs_activities (
                title,
                dept_id,
                agency_id,
                target_course,
                location,
                max_volunteers,
                estimated_hours,
                description,
                target_date,
                status,
                expires_at,
                proposal_doc,
                proposal_doc_name
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12, $13
            )
            RETURNING activity_id, expires_at
        `;

        const values = [
            title,
            dept_id,
            agency_id,
            target_course || 'All Courses',
            location,
            max_volunteers,
            estimated_hours,
            description,
            target_date,
            status,
            expires_at,
            proposal_doc,
            proposal_doc_name
        ];

        const { rows } = await pool.query(
            insert_sql,
            values
        );

        res.json({
            success: true,
            message: 'Activity proposal submitted successfully! Pending OLLCF Extension Office review.',
            activity_id: rows[0].activity_id,
            expires_at: rows[0].expires_at
        });

    } catch (err) {
        console.error('Propose Activity Error:', err);

        res.status(500).json({
            error: 'Failed to submit activity proposal.'
        });
    }
};

router.post('/activities', handleProposeActivity);

router.post('/activities/propose', handleProposeActivity);

// ==========================================
// 4. APPROVED ACTIVITIES FOR PIN MANAGEMENT
// ==========================================

router.get('/pin-activities', async (req, res) => {
    try {
        const query = `
            SELECT
                p.activity_id,
                p.title,
                p.target_date,
                p.location,
                p.estimated_hours,
                p.time_in_passcode,
                p.time_out_passcode,
                COALESCE(d.dept_name, 'Main LGU Office')
                    AS dept_name
            FROM programs_activities p
            LEFT JOIN lgu_departments d
                ON p.dept_id = d.dept_id
            WHERE p.status = 'Approved'
            ORDER BY p.activity_id DESC
        `;

        const { rows } = await pool.query(query);

        res.set('Cache-Control', 'no-store');

        res.json({
            success: true,
            activities: rows
        });

    } catch (err) {
        console.error('Fetch PIN Activities Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve activities for PIN management.'
        });
    }
});

// ==========================================
// 4B. LIVE 30-SECOND ROTATING ATTENDANCE PINS
// ==========================================

router.get('/attendance/live-pins', async (req, res) => {
    try {
        const query = `
            SELECT
                p.activity_id,
                p.title,
                p.target_date,
                p.location,
                p.estimated_hours,
                COALESCE(d.dept_name, 'Main LGU Office')
                    AS dept_name
            FROM programs_activities p
            LEFT JOIN lgu_departments d
                ON p.dept_id = d.dept_id
            WHERE p.status = 'Approved'
            ORDER BY p.activity_id DESC
        `;

        const { rows } = await pool.query(query);

        const secondsRemaining =
            30 - (Math.floor(Date.now() / 1000) % 30);

        const activitiesWithLivePins = rows.map(act => ({
            ...act,
            live_time_in_pin: generateRotatingPin(
                act.activity_id,
                'IN'
            ),
            live_time_out_pin: generateRotatingPin(
                act.activity_id,
                'OUT'
            )
        }));

        res.set('Cache-Control', 'no-store');

        res.json({
            success: true,
            secondsRemaining,
            activities: activitiesWithLivePins
        });

    } catch (err) {
        console.error('Live Rotating PINs Error:', err);

        res.status(500).json({
            error: 'Failed to generate live 30-second PINs.'
        });
    }
});

// ==========================================
// 5. MANAGE ATTENDANCE PIN PASSCODES
// ==========================================

router.post('/attendance/pins', async (req, res) => {
    const {
        activity_id,
        time_in_passcode,
        time_out_passcode
    } = req.body || {};

    const activityId = Number(activity_id);

    const timeInPin = String(time_in_passcode ?? '');
    const timeOutPin = String(time_out_passcode ?? '');

    if (
        !Number.isSafeInteger(activityId) ||
        activityId <= 0 ||
        activityId > 2147483647 ||
        !/^\d{4}$/.test(timeInPin) ||
        !/^\d{4}$/.test(timeOutPin)
    ) {
        return res.status(400).json({
            error: 'A valid activity ID and both 4-digit PINs are required.'
        });
    }

    try {
        const updateQuery = `
            UPDATE programs_activities
            SET time_in_passcode = $1,
                time_out_passcode = $2
            WHERE activity_id = $3
            AND status = 'Approved'
        `;

        const result = await pool.query(
            updateQuery,
            [
                timeInPin,
                timeOutPin,
                activityId
            ]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({
                error: 'Approved activity not found.'
            });
        }

        res.json({
            success: true,
            message: 'Attendance PIN passcodes updated successfully!'
        });

    } catch (err) {
        console.error('Manage PINs Error:', err);

        res.status(500).json({
            error: 'Failed to update venue PIN passcodes.'
        });
    }
});

// ==========================================
// 6. FETCH LGU DEPARTMENTS AND BARANGAYS
// ==========================================

router.get('/departments', async (req, res) => {
    try {
        const query = `
            SELECT
                dept_id,
                dept_name,
                office_type,
                contact_person,
                contact_email
            FROM lgu_departments
            ORDER BY office_type ASC, dept_name ASC
        `;

        const { rows } = await pool.query(query);

        const formattedDepartments = rows.map(dept => ({
            dept_id: dept.dept_id,
            dept_name: dept.dept_name,
            display_name:
                `${dept.dept_name} (${dept.office_type || 'Department'})`,
            office_type:
                dept.office_type || 'Department',
            contact_person:
                dept.contact_person || null,
            contact_email:
                dept.contact_email || null
        }));

        res.json({
            success: true,
            departments: formattedDepartments
        });

    } catch (err) {
        console.error('Fetch Departments Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve LGU departments.'
        });
    }
});

// ==========================================
// 7. CREATE LGU DEPARTMENT OR BARANGAY
// ==========================================

router.post('/departments', async (req, res) => {
    const {
        dept_name,
        office_type,
        contact_person,
        contact_email
    } = req.body || {};

    const departmentName = cleanText(dept_name);

    if (!departmentName) {
        return res.status(400).json({
            error: 'Department or Barangay name is required.'
        });
    }

    try {
        const insertQuery = `
            INSERT INTO lgu_departments (
                dept_name,
                office_type,
                contact_person,
                contact_email
            )
            VALUES ($1, $2, $3, $4)
            RETURNING
                dept_id,
                dept_name,
                office_type,
                contact_person,
                contact_email
        `;

        const values = [
            departmentName,
            cleanText(office_type) || 'Department',
            cleanText(contact_person) || null,
            cleanText(contact_email) || null
        ];

        const { rows } = await pool.query(
            insertQuery,
            values
        );

        res.json({
            success: true,
            message: 'Office/Barangay added successfully!',
            dept_id: rows[0].dept_id,
            department: rows[0]
        });

    } catch (err) {
        console.error('Create Department Error:', err);

        res.status(500).json({
            error: 'Failed to add office/barangay unit.'
        });
    }
});

// ==========================================
// 8. UPDATE LGU DEPARTMENT OR BARANGAY
// ==========================================

router.put('/departments/:deptId', async (req, res) => {
    const deptId = Number(req.params.deptId);

    const {
        dept_name,
        office_type,
        contact_person,
        contact_email
    } = req.body || {};

    const departmentName = cleanText(dept_name);

    if (
        !Number.isSafeInteger(deptId) ||
        deptId <= 0 ||
        deptId > 2147483647 ||
        !departmentName
    ) {
        return res.status(400).json({
            error: 'Valid Department ID and name are required.'
        });
    }

    try {
        const result = await pool.query(`
            UPDATE lgu_departments
            SET dept_name = $1,
                office_type = $2,
                contact_person = $3,
                contact_email = $4
            WHERE dept_id = $5
            RETURNING dept_id
        `, [
            departmentName,
            cleanText(office_type) || 'Department',
            cleanText(contact_person) || null,
            cleanText(contact_email) || null,
            deptId
        ]);

        if (result.rowCount === 0) {
            return res.status(404).json({
                error: 'Sub-unit not found.'
            });
        }

        res.json({
            success: true,
            message: 'Office/Barangay details updated successfully!'
        });

    } catch (err) {
        console.error('Update Department Error:', err);

        res.status(500).json({
            error: 'Failed to update office/barangay unit.'
        });
    }
});

module.exports = router;
