
const express = require('express');
const router = express.Router();
const pool = require('../db');
const { requireAuth } = require('../middleware/auth');

// ==========================================
// ADMIN API SECURITY
// ==========================================

router.use(requireAuth, (req, res, next) => {
    const role = String(req.user?.role || '')
        .trim()
        .toLowerCase();

    if (!['admin', 'extension director'].includes(role)) {
        return res.status(403).json({
            success: false,
            error: 'Access denied. Administrative privileges are required.'
        });
    }

    next();
});

// ==========================================
// 1. ADMIN DASHBOARD METRICS
// ==========================================

router.get('/dashboard', async (req, res) => {
    try {
        await pool.query(`
            UPDATE partnerships
            SET status = 'Expired'
            WHERE end_date < CURRENT_DATE
            AND status != 'Expired'
        `);

        await pool.query(`
            UPDATE public.programs_activities
            SET status = 'Expired'
            WHERE status = 'Pending'
            AND expires_at < CURRENT_TIMESTAMP
        `);

        const pendingStudentsRes = await pool.query(`
            SELECT COUNT(*) AS count
            FROM users
            WHERE role = 'Student'
            AND verification_status = 'Pending'
        `);

        const pendingProposalsRes = await pool.query(`
            SELECT COUNT(*) AS count
            FROM programs_activities
            WHERE status = 'Pending'
        `);

        const activeMoasRes = await pool.query(`
            SELECT COUNT(*) AS count
            FROM partnerships
            WHERE status = 'Active'
        `);

        const approvedActivitiesRes = await pool.query(`
            SELECT COUNT(*) AS count
            FROM programs_activities
            WHERE status = 'Approved'
        `);

        const proposalsFeed = await pool.query(`
            SELECT activity_id, title, target_course,
                   location, target_date
            FROM programs_activities
            WHERE status = 'Pending'
            ORDER BY activity_id DESC
            LIMIT 5
        `);

        const studentsFeed = await pool.query(`
            SELECT user_id, full_name, student_id, course
            FROM users
            WHERE role = 'Student'
            AND verification_status = 'Pending'
            ORDER BY user_id DESC
            LIMIT 5
        `);

        res.json({
            success: true,
            metrics: {
                pendingStudents: parseInt(
                    pendingStudentsRes.rows[0].count, 10
                ),
                pendingProposals: parseInt(
                    pendingProposalsRes.rows[0].count, 10
                ),
                activeMoas: parseInt(
                    activeMoasRes.rows[0].count, 10
                ),
                approvedActivities: parseInt(
                    approvedActivitiesRes.rows[0].count, 10
                )
            },
            feeds: {
                pendingProposals: proposalsFeed.rows,
                pendingStudents: studentsFeed.rows
            }
        });

    } catch (err) {
        console.error('Admin Dashboard Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve admin dashboard metrics.'
        });
    }
});

// ==========================================
// 2. STUDENT ENROLLMENT VERIFICATION
// ==========================================

router.get('/students', async (req, res) => {
    try {
        const pending = await pool.query(`
            SELECT user_id, full_name, student_id,
                   course, email, verification_status,
                   verification_doc_name,
                   (verification_doc IS NOT NULL) AS has_doc,
                   created_at
            FROM users
            WHERE role = 'Student'
            AND verification_status = 'Pending'
            ORDER BY user_id DESC
        `);

        const verified = await pool.query(`
            SELECT user_id, full_name, student_id,
                   course, email, verification_status,
                   verification_doc_name,
                   (verification_doc IS NOT NULL) AS has_doc,
                   created_at
            FROM users
            WHERE role = 'Student'
            AND verification_status = 'Approved'
            ORDER BY user_id DESC
        `);

        res.json({
            success: true,
            pendingStudents: pending.rows,
            verifiedStudents: verified.rows
        });

    } catch (err) {
        console.error('Student List Error:', err);

        res.status(500).json({
            error: 'Failed to fetch student lists.'
        });
    }
});

// ==========================================
// VIEW STUDENT DETAILS
// ==========================================

router.get('/students/:userId', async (req, res) => {
    const userId = Number(req.params.userId);

    if (
        !Number.isSafeInteger(userId) ||
        userId <= 0 ||
        userId > 2147483647
    ) {
        return res.status(400).json({
            error: 'Invalid student user ID.'
        });
    }

    try {
        const result = await pool.query(`
            SELECT user_id, full_name, student_id,
                   course, email, verification_status,
                   verification_doc,
                   verification_doc_name,
                   created_at
            FROM users
            WHERE user_id = $1
            AND role = 'Student'
        `, [userId]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Student record not found.'
            });
        }

        res.json({
            success: true,
            student: result.rows[0]
        });

    } catch (err) {
        console.error('Fetch Student Details Error:', err);

        res.status(500).json({
            error: 'Failed to load student details.'
        });
    }
});

// ==========================================
// APPROVE OR REJECT LEGACY STUDENT ACCOUNTS
// ==========================================

router.post('/students/verify', async (req, res) => {
    const { user_id, action } = req.body || {};
    const adminId = req.user.user_id;
    const studentId = Number(user_id);

    if (
        !Number.isSafeInteger(studentId) ||
        studentId <= 0 ||
        studentId > 2147483647 ||
        !['approve', 'reject'].includes(action)
    ) {
        return res.status(400).json({
            error: 'Invalid student user ID or verification action.'
        });
    }

    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        const newStatus =
            action === 'approve' ? 'Approved' : 'Rejected';

        const isVerified = action === 'approve';

        const result = await client.query(`
            UPDATE users
            SET verification_status = $1,
                is_verified = $2
            WHERE user_id = $3
            AND role = 'Student'
            RETURNING user_id
        `, [newStatus, isVerified, studentId]);

        if (result.rows.length === 0) {
            await client.query('ROLLBACK');

            return res.status(404).json({
                error: 'Student account not found.'
            });
        }

        const logAction =
            `${action === 'approve' ? 'Approved' : 'Rejected'} Student Account ID #${studentId}`;

        await client.query(`
            INSERT INTO activity_logs
                (user_id, action_taken)
            VALUES ($1, $2)
        `, [adminId, logAction]);

        await client.query('COMMIT');

        res.json({
            success: true,
            message: `Student account ${newStatus.toLowerCase()} successfully.`
        });

    } catch (err) {
        if (client) {
            await client.query('ROLLBACK').catch(error => {
                console.error('Rollback Error:', error);
            });
        }

        console.error('Student Verification Error:', err);

        res.status(500).json({
            error: 'Failed to update student verification status.'
        });

    } finally {
        if (client) client.release();
    }
});

// ==========================================
// 3. GET ALL EXTENSION ACTIVITIES
// ==========================================

router.get('/activities', async (req, res) => {
    try {
        await pool.query(`
            UPDATE public.programs_activities
            SET status = 'Expired'
            WHERE status = 'Pending'
            AND expires_at < CURRENT_TIMESTAMP
        `);

        const query = `
            SELECT
                a.activity_id,
                a.title,
                a.description,
                a.target_course,
                a.location,
                a.target_date,
                a.previous_target_date,
                a.reschedule_reason,
                a.rescheduled_at,
                a.estimated_hours,
                a.max_volunteers,
                a.status,
                a.rejection_reason,
                a.proposal_doc_name,
                (a.proposal_doc IS NOT NULL) AS has_attachment,
                ag.agency_name,
                d.dept_name
            FROM public.programs_activities a
            LEFT JOIN public.agencies ag
                ON a.agency_id = ag.agency_id
            LEFT JOIN public.lgu_departments d
                ON a.dept_id = d.dept_id
            ORDER BY a.activity_id DESC
        `;

        const { rows } = await pool.query(query);

        res.json({
            success: true,
            activities: rows
        });

    } catch (err) {
        console.error('Error fetching activities:', err);

        res.status(500).json({
            error: 'Server error while fetching activities.'
        });
    }
});

// ==========================================
// VIEW PROPOSAL ATTACHMENT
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
                error: 'Extension activity not found.'
            });
        }

        const row = result.rows[0];

        if (!row.proposal_doc) {
            return res.status(404).json({
                error: 'No downloadable attachment was provided for this activity.'
            });
        }

        res.json({
            success: true,
            title: row.title,
            proposal_doc: row.proposal_doc,
            proposal_doc_name:
                row.proposal_doc_name ||
                `Activity_${activityId}_Proposal`
        });

    } catch (err) {
        console.error('Fetch Activity Attachment Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve activity attachment.'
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

    const adminId = req.user.user_id;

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
                error: 'Extension activity not found.'
            });
        }

        const act = existingRes.rows[0];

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

        const reviewerName =
            req.user.full_name || 'Extension Director';

        let logText =
            `Extension Director (${reviewerName}) rescheduled '${act.title}' from ${oldDateStr} to ${new_target_date}`;

        if (cleanReason) {
            logText += `. Reason: ${cleanReason}`;
        }

        await pool.query(`
            INSERT INTO activity_logs
                (activity_id, user_id, action_taken)
            VALUES ($1, $2, $3)
        `, [activityId, adminId, logText]);

        res.json({
            success: true,
            message: `Activity '${act.title}' rescheduled from ${oldDateStr} to ${new_target_date}.`
        });

    } catch (err) {
        console.error('Admin Reschedule Activity Error:', err);

        res.status(500).json({
            error: 'Failed to reschedule activity.'
        });
    }
});

// ==========================================
// 4. EVALUATE ACTIVITY PROPOSALS
// ==========================================

router.post('/activities/evaluate', async (req, res) => {
    const {
        activity_id,
        decision,
        rejection_reason
    } = req.body || {};

    const adminId = req.user.user_id;
    const activityId = Number(activity_id);

    if (
        !Number.isSafeInteger(activityId) ||
        activityId <= 0 ||
        activityId > 2147483647 ||
        !['approve', 'reject'].includes(decision)
    ) {
        return res.status(400).json({
            error: 'Invalid activity ID or evaluation decision.'
        });
    }

    if (
        decision === 'reject' &&
        (
            typeof rejection_reason !== 'string' ||
            rejection_reason.trim() === ''
        )
    ) {
        return res.status(400).json({
            error: 'A valid rejection reason is required when rejecting an activity.'
        });
    }

    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        const statusVal =
            decision === 'approve' ? 'Approved' : 'Rejected';

        const reasonText =
            decision === 'reject'
                ? rejection_reason.trim()
                : null;

        const result = await client.query(`
            UPDATE programs_activities
            SET status = $1,
                rejection_reason = $2
            WHERE activity_id = $3
            RETURNING activity_id
        `, [statusVal, reasonText, activityId]);

        if (result.rows.length === 0) {
            await client.query('ROLLBACK');

            return res.status(404).json({
                error: 'Extension activity not found.'
            });
        }

        const reviewerName =
            req.user.full_name || 'Extension Director';

        let logText =
            `Extension Activity ID #${activityId} was ${statusVal.toLowerCase()} by ${reviewerName}`;

        if (decision === 'reject') {
            logText += `. Reason: ${reasonText}`;
        }

        await client.query(`
            INSERT INTO activity_logs
                (activity_id, user_id, action_taken)
            VALUES ($1, $2, $3)
        `, [activityId, adminId, logText]);

        await client.query('COMMIT');

        res.json({
            success: true,
            message: `Activity proposal marked as ${statusVal}.`
        });

    } catch (err) {
        if (client) {
            await client.query('ROLLBACK').catch(error => {
                console.error('Rollback Error:', error);
            });
        }

        console.error('Proposal Evaluation Error:', err);

        res.status(500).json({
            error: 'Failed to evaluate activity proposal.'
        });

    } finally {
        if (client) client.release();
    }
});

// ==========================================
// 5. ATTENDANCE AND CERTIFICATE AUDIT
// ==========================================

router.get('/attendance/audit/:activityId', async (req, res) => {
    const activityId = Number(req.params.activityId);

    if (
        !Number.isSafeInteger(activityId) ||
        activityId <= 0 ||
        activityId > 2147483647
    ) {
        return res.status(400).json({
            error: 'Valid activity ID required.'
        });
    }

    try {
        const actQuery = `
            SELECT p.*, d.dept_name
            FROM programs_activities p
            LEFT JOIN lgu_departments d
                ON p.dept_id = d.dept_id
            WHERE p.activity_id = $1
        `;

        const actRes = await pool.query(
            actQuery,
            [activityId]
        );

        if (actRes.rows.length === 0) {
            return res.status(404).json({
                error: 'Extension activity not found.'
            });
        }

        const participantsQuery = `
            SELECT ap.*,
                COALESCE(ap.time_in, ap.time_in_at)
                    AS formatted_time_in,
                COALESCE(ap.time_out, ap.time_out_at)
                    AS formatted_time_out,
                u.full_name,
                u.student_id,
                u.email,
                u.course,
                p.estimated_hours AS target_hours
            FROM activity_participants ap
            JOIN users u
                ON ap.user_id = u.user_id
            JOIN programs_activities p
                ON ap.activity_id = p.activity_id
            WHERE ap.activity_id = $1
            ORDER BY ap.participant_id DESC
        `;

        const participantsRes = await pool.query(
            participantsQuery,
            [activityId]
        );

        const auditRecords = participantsRes.rows.map(row => {
            const rendered = parseFloat(row.hours_rendered || 0);
            const target = parseFloat(row.target_hours || 0);

            const isCompleted =
                row.target_reached === true ||
                (rendered >= target && target > 0) ||
                row.certificate_issued === true;

            const isEarlyOut =
                !isCompleted && Boolean(row.early_out_reason);

            let certNo = row.certificate_no;

            if (!certNo && isCompleted) {
                certNo =
                    `CERT-2026-${row.participant_id.toString().padStart(5, '0')}`;
            }

            return {
                ...row,
                hours_rendered: rendered,
                target_hours: target,
                certificate_no: certNo,
                is_eligible: isCompleted,
                is_early_out: isEarlyOut
            };
        });

        res.json({
            success: true,
            activity: actRes.rows[0],
            participants: auditRecords
        });

    } catch (err) {
        console.error('Attendance Audit Error:', err);

        res.status(500).json({
            error: 'Failed to load attendance audit log.'
        });
    }
});

// ==========================================
// GET APPROVED ACTIVITIES
// ==========================================

router.get('/activities/approved', async (req, res) => {
    try {
        const query = `
            SELECT activity_id,
                   title,
                   target_date,
                   target_course,
                   estimated_hours
            FROM programs_activities
            WHERE status = 'Approved'
            ORDER BY activity_id DESC
        `;

        const { rows } = await pool.query(query);

        res.json({
            success: true,
            activities: rows
        });

    } catch (err) {
        console.error('Fetch Approved Activities Error:', err);

        res.status(500).json({
            error: 'Failed to fetch approved activities.'
        });
    }
});

// ==========================================
// 6. FILTER ACTIVITIES BY STATUS
// ==========================================

router.get('/activities/list', async (req, res) => {
    const status = req.query.status || 'Pending';

    try {
        await pool.query(`
            UPDATE public.programs_activities
            SET status = 'Expired'
            WHERE status = 'Pending'
            AND expires_at < CURRENT_TIMESTAMP
        `);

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
                p.expires_at,
                p.proposal_doc_name,
                (p.proposal_doc IS NOT NULL) AS has_attachment,
                d.dept_name
            FROM programs_activities p
            LEFT JOIN lgu_departments d
                ON p.dept_id = d.dept_id
        `;

        const params = [];

        if (status !== 'All') {
            query += ' WHERE p.status = $1';
            params.push(status);
        }

        query += ' ORDER BY p.activity_id DESC';

        const { rows } = await pool.query(query, params);

        res.json({
            success: true,
            activities: rows,
            filterStatus: status
        });

    } catch (err) {
        console.error('Fetch Admin Activities Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve extension activities.'
        });
    }
});

module.exports = router;
