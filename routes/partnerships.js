
const express = require('express');
const router = express.Router();
const pool = require('../db');
const { requireAuth } = require('../middleware/auth');

// ==========================================
// PARTNERSHIP API SECURITY
// ==========================================

const ADMIN_ROLES = [
    'admin',
    'extension director'
];

const PARTNERSHIP_ROLES = [
    'admin',
    'extension director',
    'agency admin',
    'lgu coordinator',
    'lgu'
];

// Only authorized administrative and LGU
// accounts can access partnership records.

router.use(requireAuth, (req, res, next) => {
    const role = String(req.user?.role || '')
        .trim()
        .toLowerCase();

    if (!PARTNERSHIP_ROLES.includes(role)) {
        return res.status(403).json({
            success: false,
            error: 'Access denied. You are not authorized to access partnership records.'
        });
    }

    next();
});

// ==========================================
// ADMIN-ONLY PARTNERSHIP OPERATIONS
// ==========================================

function requireAdmin(req, res, next) {
    const role = String(req.user?.role || '')
        .trim()
        .toLowerCase();

    if (!ADMIN_ROLES.includes(role)) {
        return res.status(403).json({
            success: false,
            error: 'Administrative privileges are required.'
        });
    }

    next();
}

// ==========================================
// INPUT VALIDATION HELPERS
// ==========================================

function cleanText(value) {
    return typeof value === 'string'
        ? value.trim()
        : '';
}

function isValidDate(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
    );
}

// ==========================================
// 1. LIST ALL PARTNERSHIP MOAs
// ==========================================

router.get('/', async (req, res) => {
    try {
        // Automatically expire past agreements.

        await pool.query(`
            UPDATE partnerships
            SET status = 'Expired'
            WHERE end_date < CURRENT_DATE
            AND status != 'Expired'
        `);

        const moaQuery = `
            SELECT
                p.partnership_id,
                p.moa_title,
                p.scope_area,
                a.agency_name,
                a.agency_type,
                p.start_date,
                p.end_date,
                p.status,
                p.ollcf_signatory,
                p.partner_signatory,
                (p.end_date::date - CURRENT_DATE)
                    AS days_remaining
            FROM partnerships p
            JOIN agencies a
                ON p.agency_id = a.agency_id
            ORDER BY
                CASE
                    WHEN p.end_date::date < CURRENT_DATE
                        THEN 1
                    WHEN (p.end_date::date - CURRENT_DATE) <= 30
                        THEN 2
                    ELSE 3
                END ASC,
                p.end_date ASC
        `;

        const { rows } = await pool.query(moaQuery);

        const enriched = rows.map(row => {
            const daysRemaining =
                parseInt(row.days_remaining, 10);

            let urgency_level = 'active';

            if (
                daysRemaining < 0 ||
                row.status === 'Expired'
            ) {
                urgency_level = 'expired';

            } else if (daysRemaining <= 7) {
                urgency_level = 'critical';

            } else if (daysRemaining <= 30) {
                urgency_level = 'warning';
            }

            return {
                ...row,
                days_remaining: daysRemaining,
                urgency_level
            };
        });

        const urgentAlerts = enriched.filter(m =>
            [
                'expired',
                'critical',
                'warning'
            ].includes(m.urgency_level)
        );

        res.json({
            success: true,
            partnerships: enriched,
            urgentAlerts,
            summary: {
                expiredCount: enriched.filter(m =>
                    m.urgency_level === 'expired'
                ).length,

                expiringSoonCount: enriched.filter(m =>
                    ['critical', 'warning'].includes(
                        m.urgency_level
                    )
                ).length,

                activeCount: enriched.filter(m =>
                    m.status === 'Active'
                ).length
            }
        });

    } catch (err) {
        console.error('Fetch Partnerships Error:', err);

        res.status(500).json({
            error: 'Failed to retrieve partnership agreements.'
        });
    }
});

// ==========================================
// 2. REGISTER NEW MOA AGREEMENT
// ADMIN AND EXTENSION DIRECTOR ONLY
// ==========================================

router.post('/create', requireAdmin, async (req, res) => {
    const {
        agency_id,
        moa_title,
        scope_area,
        start_date,
        end_date,
        ollcf_signatory,
        partner_signatory,
        terms_summary
    } = req.body || {};

    const agencyId = Number(agency_id);
    const moaTitle = cleanText(moa_title);

    if (
        !Number.isSafeInteger(agencyId) ||
        agencyId <= 0 ||
        agencyId > 2147483647 ||
        !moaTitle ||
        !start_date ||
        !end_date
    ) {
        return res.status(400).json({
            error: 'Partner Agency, MOA Title, Start Date, and Expiration Date are required fields.'
        });
    }

    if (
        !isValidDate(start_date) ||
        !isValidDate(end_date)
    ) {
        return res.status(400).json({
            error: 'Invalid start date or expiration date.'
        });
    }

    if (end_date < start_date) {
        return res.status(400).json({
            error: 'Expiration date cannot be earlier than the start date.'
        });
    }

    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        const agencyResult = await client.query(`
            SELECT agency_id
            FROM agencies
            WHERE agency_id = $1
        `, [agencyId]);

        if (agencyResult.rows.length === 0) {
            await client.query('ROLLBACK');

            return res.status(404).json({
                error: 'Partner agency not found.'
            });
        }

        const insertQuery = `
            INSERT INTO partnerships (
                agency_id,
                moa_title,
                scope_area,
                start_date,
                end_date,
                status,
                ollcf_signatory,
                partner_signatory,
                terms_summary
            )
            VALUES (
                $1,
                $2,
                $3,
                $4,
                $5,
                CASE
                    WHEN $5::date < CURRENT_DATE
                        THEN 'Expired'
                    ELSE 'Active'
                END,
                $6,
                $7,
                $8
            )
            RETURNING partnership_id
        `;

        const values = [
            agencyId,
            moaTitle,
            cleanText(scope_area) || 'IT & Digital Literacy',
            start_date,
            end_date,
            cleanText(ollcf_signatory),
            cleanText(partner_signatory),
            cleanText(terms_summary)
        ];

        const newMoa = await client.query(
            insertQuery,
            values
        );

        const userId = req.user.user_id;

        await client.query(`
            INSERT INTO activity_logs
                (user_id, action_taken)
            VALUES ($1, $2)
        `, [
            userId,
            `Registered New MOA: ${moaTitle}`
        ]);

        await client.query('COMMIT');

        res.json({
            success: true,
            message: 'Partnership MOA registered successfully!',
            partnership_id:
                newMoa.rows[0].partnership_id
        });

    } catch (err) {
        if (client) {
            await client.query('ROLLBACK').catch(error => {
                console.error('Rollback Error:', error);
            });
        }

        console.error('Create MOA Error:', err);

        res.status(500).json({
            error: 'Failed to register partnership agreement.'
        });

    } finally {
        if (client) client.release();
    }
});

// ==========================================
// 3. RENEW MOA EXPIRATION DATE
// ADMIN AND EXTENSION DIRECTOR ONLY
// ==========================================

router.put('/:partnershipId/renew', requireAdmin, async (req, res) => {
    const partnershipId = Number(
        req.params.partnershipId
    );

    const { new_end_date } = req.body || {};

    if (
        !Number.isSafeInteger(partnershipId) ||
        partnershipId <= 0 ||
        partnershipId > 2147483647 ||
        !new_end_date
    ) {
        return res.status(400).json({
            error: 'Partnership ID and new expiration date are required.'
        });
    }

    if (!isValidDate(new_end_date)) {
        return res.status(400).json({
            error: 'Invalid expiration date.'
        });
    }

    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        const existing = await client.query(`
            SELECT
                partnership_id,
                moa_title,
                start_date,
                end_date
            FROM partnerships
            WHERE partnership_id = $1
            FOR UPDATE
        `, [partnershipId]);

        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');

            return res.status(404).json({
                error: 'Partnership MOA not found.'
            });
        }

        const moa = existing.rows[0];

        const updateResult = await client.query(`
            UPDATE partnerships
            SET end_date = $1,
                status = CASE
                    WHEN $1::date < CURRENT_DATE
                        THEN 'Expired'
                    ELSE 'Active'
                END
            WHERE partnership_id = $2
            AND $1::date >= start_date::date
            RETURNING partnership_id
        `, [
            new_end_date,
            partnershipId
        ]);

        if (updateResult.rowCount === 0) {
            await client.query('ROLLBACK');

            return res.status(400).json({
                error: 'New expiration date cannot be earlier than the MOA start date.'
            });
        }

        const userId = req.user.user_id;

        await client.query(`
            INSERT INTO activity_logs
                (user_id, action_taken)
            VALUES ($1, $2)
        `, [
            userId,
            `Renewed MOA '${moa.moa_title}' until ${new_end_date}`
        ]);

        await client.query('COMMIT');

        res.json({
            success: true,
            message: `MOA '${moa.moa_title}' renewed through ${new_end_date}.`
        });

    } catch (err) {
        if (client) {
            await client.query('ROLLBACK').catch(error => {
                console.error('Rollback Error:', error);
            });
        }

        console.error('Renew MOA Error:', err);

        res.status(500).json({
            error: 'Failed to renew MOA agreement.'
        });

    } finally {
        if (client) client.release();
    }
});

// ==========================================
// 4. PARTNER AGENCIES DIRECTORY
// ==========================================

router.get('/agencies', async (req, res) => {
    try {
        const query = `
            SELECT
                agency_id,
                agency_name,
                agency_type,
                contact_person,
                contact_email
            FROM agencies
            ORDER BY agency_name ASC
        `;

        const { rows } = await pool.query(query);

        res.json({
            success: true,
            agencies: rows
        });

    } catch (err) {
        console.error('Fetch Agencies Error:', err);

        res.status(500).json({
            error: 'Failed to fetch partner agency directory.'
        });
    }
});

module.exports = router;
