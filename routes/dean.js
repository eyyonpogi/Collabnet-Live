const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');

const {
    verifyToken,
    requireRole
} = require('../middleware/auth');

// ==========================================
// DEAN API AUTHORIZATION
// ==========================================

router.use(
    verifyToken,
    requireRole('Dean')
);

// ==========================================
// HELPER FUNCTIONS
// ==========================================

function cleanText(value) {
    return typeof value === 'string'
        ? value.trim()
        : '';
}

function validId(value) {
    const id = Number(value);

    return Number.isSafeInteger(id)
        && id > 0
        && id <= 2147483647;
}

function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        && email.length <= 100;
}

function validPassword(password) {
    return typeof password === 'string'
        && password.length >= 8
        && Buffer.byteLength(password, 'utf8') <= 72;
}

const VALID_YEAR_LEVELS = [
    '1st Year',
    '2nd Year',
    '3rd Year',
    '4th Year',
    '5th Year'
];

const VALID_STATUSES = [
    'Approved',
    'Pending',
    'Rejected'
];

// Only return safe student information.
// Never return password hashes.

const STUDENT_FIELDS = `
    u.user_id,
    u.full_name,
    u.email,
    u.student_id,
    u.course,
    u.year_level,
    u.role,
    u.is_verified,
    u.verification_status,
    u.must_change_password,
    u.created_by,
    u.created_at,
    u.password_changed_at
`;

// ==========================================
// HELPER: CHECK DEPARTMENT
// ==========================================

async function findDepartment(departmentId) {

    const result = await db.query(
        `SELECT
            department_id,
            department_name
         FROM academic_departments
         WHERE department_id = $1`,
        [departmentId]
    );

    return result.rows[0] || null;
}

// ==========================================
// HELPER: VALIDATE COURSE AND DEPARTMENT
// ==========================================

async function findDepartmentCourse(
    departmentId,
    courseId
) {

    const result = await db.query(
        `SELECT
            c.course_id,
            c.course_code,
            c.course_name,
            c.department_id,
            d.department_name
         FROM academic_courses c
         JOIN academic_departments d
            ON c.department_id = d.department_id
         WHERE c.department_id = $1
           AND c.course_id = $2`,
        [departmentId, courseId]
    );

    return result.rows[0] || null;
}

// ==========================================
// HELPER: CHECK DUPLICATE LOGIN IDENTIFIERS
// ==========================================

async function findDuplicateStudent(
    studentId,
    email,
    excludeUserId = null
) {

    const result = await db.query(
        `SELECT
            user_id,
            student_id,
            email
         FROM users
         WHERE (
            LOWER(student_id) = LOWER($1)
            OR LOWER(email) = LOWER($2)
            OR LOWER(email) = LOWER($1)
            OR LOWER(student_id) = LOWER($2)
         )
         AND (
            $3::integer IS NULL
            OR user_id != $3
         )
         LIMIT 1`,
        [
            studentId,
            email,
            excludeUserId
        ]
    );

    return result.rows[0] || null;
}

// ==========================================
// GET: DEAN API HEALTH CHECK
// ==========================================

router.get('/health', (req, res) => {

    return res.json({
        success: true,
        message: 'Dean API is working.',
        user: {
            user_id: req.user.user_id,
            full_name: req.user.full_name,
            role: req.user.role
        }
    });
});

// ==========================================
// GET: ALL ACADEMIC DEPARTMENTS
// ==========================================

router.get('/departments', async (req, res) => {

    try {

        const result = await db.query(
            `SELECT
                d.department_id,
                d.department_name,

                (
                    SELECT COUNT(*)
                    FROM academic_courses c
                    WHERE c.department_id = d.department_id
                )::int AS total_courses,

                (
                    SELECT COUNT(*)
                    FROM users u
                    JOIN academic_courses c
                        ON LOWER(TRIM(u.course)) =
                           LOWER(TRIM(c.course_code))
                    WHERE c.department_id = d.department_id
                      AND u.role = 'Student'
                )::int AS total_students

             FROM academic_departments d

             ORDER BY d.department_name ASC`
        );

        return res.json({
            success: true,
            departments: result.rows
        });

    } catch (err) {

        console.error(
            'Fetch Departments Error:',
            err
        );

        return res.status(500).json({
            success: false,
            message: 'Failed to retrieve departments.'
        });
    }
});

// ==========================================
// GET: COURSES UNDER SELECTED DEPARTMENT
// ==========================================

router.get(
    '/departments/:id/courses',
    async (req, res) => {

        const departmentId = req.params.id;

        if (!validId(departmentId)) {

            return res.status(400).json({
                success: false,
                message: 'Invalid department ID.'
            });
        }

        try {

            const department =
                await findDepartment(departmentId);

            if (!department) {

                return res.status(404).json({
                    success: false,
                    message: 'Department not found.'
                });
            }

            const result = await db.query(
                `SELECT
                    c.course_id,
                    c.department_id,
                    c.course_code,
                    c.course_name,

                    (
                        SELECT COUNT(*)
                        FROM users u
                        WHERE u.role = 'Student'
                          AND LOWER(TRIM(u.course)) =
                              LOWER(TRIM(c.course_code))
                    )::int AS total_students

                 FROM academic_courses c

                 WHERE c.department_id = $1

                 ORDER BY c.course_name ASC`,
                [departmentId]
            );

            return res.json({
                success: true,
                department,
                courses: result.rows
            });

        } catch (err) {

            console.error(
                'Fetch Department Courses Error:',
                err
            );

            return res.status(500).json({
                success: false,
                message: 'Failed to retrieve courses.'
            });
        }
    }
);

// ==========================================
// GET: DEPARTMENT DASHBOARD STATISTICS
// ==========================================

router.get(
    '/departments/:id/stats',
    async (req, res) => {

        const departmentId = req.params.id;

        if (!validId(departmentId)) {

            return res.status(400).json({
                success: false,
                message: 'Invalid department ID.'
            });
        }

        try {

            const department =
                await findDepartment(departmentId);

            if (!department) {

                return res.status(404).json({
                    success: false,
                    message: 'Department not found.'
                });
            }

            const statsResult = await db.query(
                `SELECT

                    COUNT(*)::int AS total_students,

                    COUNT(*) FILTER (
                        WHERE u.is_verified = TRUE
                    )::int AS verified_students,

                    COUNT(*) FILTER (
                        WHERE u.verification_status = 'Pending'
                    )::int AS pending_students,

                    COUNT(*) FILTER (
                        WHERE u.verification_status = 'Rejected'
                    )::int AS rejected_students,

                    COUNT(*) FILTER (
                        WHERE u.must_change_password = TRUE
                    )::int AS temporary_password_accounts,

                    COUNT(*) FILTER (
                        WHERE u.must_change_password = FALSE
                    )::int AS password_ready_accounts,

                    COUNT(*) FILTER (
                        WHERE u.year_level IS NULL
                           OR TRIM(u.year_level) = ''
                    )::int AS unassigned_year_level

                 FROM users u

                 JOIN academic_courses c
                    ON LOWER(TRIM(u.course)) =
                       LOWER(TRIM(c.course_code))

                 WHERE u.role = 'Student'
                   AND c.department_id = $1`,
                [departmentId]
            );

            const coursesResult = await db.query(
                `SELECT
                    c.course_id,
                    c.course_code,
                    c.course_name,
                    COUNT(u.user_id)::int AS total_students

                 FROM academic_courses c

                 LEFT JOIN users u
                    ON LOWER(TRIM(u.course)) =
                       LOWER(TRIM(c.course_code))
                    AND u.role = 'Student'

                 WHERE c.department_id = $1

                 GROUP BY
                    c.course_id,
                    c.course_code,
                    c.course_name

                 ORDER BY c.course_name ASC`,
                [departmentId]
            );

            return res.json({
                success: true,
                department,
                stats: statsResult.rows[0],
                course_breakdown: coursesResult.rows
            });

        } catch (err) {

            console.error(
                'Department Statistics Error:',
                err
            );

            return res.status(500).json({
                success: false,
                message: 'Failed to retrieve department statistics.'
            });
        }
    }
);

// ==========================================
// GET: STUDENTS WITH FILTERS AND SEARCH
// ==========================================

router.get('/students', async (req, res) => {

    const departmentId = req.query.department_id;

    const courseId = req.query.course_id;

    const yearLevel = cleanText(
        req.query.year_level
    );

    const status = cleanText(
        req.query.status
    );

    const search = cleanText(
        req.query.search
    );

    if (!validId(departmentId)) {

        return res.status(400).json({
            success: false,
            message: 'A valid department ID is required.'
        });
    }

    try {

        const department =
            await findDepartment(departmentId);

        if (!department) {

            return res.status(404).json({
                success: false,
                message: 'Department not found.'
            });
        }

        const params = [departmentId];

        let query = `
            SELECT
                ${STUDENT_FIELDS},
                c.course_id,
                c.course_name,
                d.department_id,
                d.department_name

            FROM users u

            JOIN academic_courses c
                ON LOWER(TRIM(u.course)) =
                   LOWER(TRIM(c.course_code))

            JOIN academic_departments d
                ON c.department_id = d.department_id

            WHERE u.role = 'Student'
              AND d.department_id = $1
        `;

        // Filter by course.

        if (courseId && courseId !== 'all') {

            if (!validId(courseId)) {

                return res.status(400).json({
                    success: false,
                    message: 'Invalid course ID.'
                });
            }

            const course =
                await findDepartmentCourse(
                    departmentId,
                    courseId
                );

            if (!course) {

                return res.status(400).json({
                    success: false,
                    message:
                        'The selected course does not belong ' +
                        'to this department.'
                });
            }

            params.push(courseId);

            query += `
                AND c.course_id = $${params.length}
            `;
        }

        // Filter by year level.

        if (yearLevel && yearLevel !== 'all') {

            if (yearLevel === 'Unassigned') {

                query += `
                    AND (
                        u.year_level IS NULL
                        OR TRIM(u.year_level) = ''
                    )
                `;

            } else {

                if (!VALID_YEAR_LEVELS.includes(yearLevel)) {

                    return res.status(400).json({
                        success: false,
                        message: 'Invalid year level.'
                    });
                }

                params.push(yearLevel);

                query += `
                    AND u.year_level = $${params.length}
                `;
            }
        }

        // Filter by verification status.

        if (status && status !== 'all') {

            if (!VALID_STATUSES.includes(status)) {

                return res.status(400).json({
                    success: false,
                    message: 'Invalid verification status.'
                });
            }

            params.push(status);

            query += `
                AND u.verification_status = $${params.length}
            `;
        }

        // Search student name, ID or email.

        if (search) {

            params.push(`%${search}%`);

            const index = params.length;

            query += `
                AND (
                    u.full_name ILIKE $${index}
                    OR u.student_id ILIKE $${index}
                    OR u.email ILIKE $${index}
                )
            `;
        }

        query += `
            ORDER BY u.full_name ASC, u.user_id ASC
        `;

        const result = await db.query(
            query,
            params
        );

        return res.json({
            success: true,
            department,
            total_students: result.rows.length,
            students: result.rows
        });

    } catch (err) {

        console.error(
            'Fetch Department Students Error:',
            err
        );

        return res.status(500).json({
            success: false,
            message: 'Failed to retrieve students.'
        });
    }
});

// ==========================================
// GET: INDIVIDUAL STUDENT DETAILS
// ==========================================

router.get('/students/:id', async (req, res) => {

    const studentUserId = req.params.id;

    const departmentId = req.query.department_id;

    if (
        !validId(studentUserId) ||
        !validId(departmentId)
    ) {

        return res.status(400).json({
            success: false,
            message:
                'Valid student and department IDs are required.'
        });
    }

    try {

        const result = await db.query(
            `SELECT
                ${STUDENT_FIELDS},
                c.course_id,
                c.course_name,
                d.department_id,
                d.department_name

             FROM users u

             JOIN academic_courses c
                ON LOWER(TRIM(u.course)) =
                   LOWER(TRIM(c.course_code))

             JOIN academic_departments d
                ON c.department_id = d.department_id

             WHERE u.user_id = $1
               AND u.role = 'Student'
               AND d.department_id = $2`,
            [
                studentUserId,
                departmentId
            ]
        );

        if (result.rows.length === 0) {

            return res.status(404).json({
                success: false,
                message:
                    'Student not found in the selected department.'
            });
        }

        const statsResult = await db.query(
            `SELECT
                COUNT(*)::int AS joined_activities,

                COALESCE(
                    SUM(hours_rendered),
                    0
                ) AS total_hours,

                COUNT(*) FILTER (
                    WHERE target_reached = TRUE
                )::int AS completed_activities,

                COUNT(*) FILTER (
                    WHERE certificate_issued = TRUE
                )::int AS certificates_issued

             FROM activity_participants

             WHERE user_id = $1`,
            [studentUserId]
        );

        const stats = statsResult.rows[0];

        return res.json({
            success: true,
            student: result.rows[0],
            stats: {
                joined_activities:
                    stats.joined_activities,

                total_hours:
                    parseFloat(stats.total_hours || 0),

                completed_activities:
                    stats.completed_activities,

                certificates_issued:
                    stats.certificates_issued
            }
        });

    } catch (err) {

        console.error(
            'Fetch Student Details Error:',
            err
        );

        return res.status(500).json({
            success: false,
            message: 'Failed to retrieve student details.'
        });
    }
});

// ==========================================
// POST: CREATE STUDENT ACCOUNT
// ==========================================

router.post('/students', async (req, res) => {

    const departmentId = req.body.department_id;

    const courseId = req.body.course_id;

    const fullName = cleanText(
        req.body.full_name
    );

    const studentId = cleanText(
        req.body.student_id
    );

    const email = cleanText(
        req.body.email
    ).toLowerCase();

    const yearLevel = cleanText(
        req.body.year_level
    );

    const temporaryPassword =
        req.body.temporary_password;

    const deanUserId = req.user.user_id;

    // Validate required information.

    if (
        !validId(departmentId) ||
        !validId(courseId) ||
        !fullName ||
        !studentId ||
        !email ||
        !yearLevel
    ) {

        return res.status(400).json({
            success: false,
            message: 'Please complete all required fields.'
        });
    }

    if (fullName.length > 100) {

        return res.status(400).json({
            success: false,
            message:
                'Full name must not exceed 100 characters.'
        });
    }

    if (studentId.length > 50) {

        return res.status(400).json({
            success: false,
            message:
                'Student ID must not exceed 50 characters.'
        });
    }

    if (!validEmail(email)) {

        return res.status(400).json({
            success: false,
            message: 'Please provide a valid email address.'
        });
    }

    if (!VALID_YEAR_LEVELS.includes(yearLevel)) {

        return res.status(400).json({
            success: false,
            message: 'Please select a valid year level.'
        });
    }

    if (!validPassword(temporaryPassword)) {

        return res.status(400).json({
            success: false,
            message:
                'Temporary password must contain at least ' +
                '8 characters and must not exceed 72 bytes.'
        });
    }

    try {

        // Validate selected course and department.

        const course =
            await findDepartmentCourse(
                departmentId,
                courseId
            );

        if (!course) {

            return res.status(400).json({
                success: false,
                message:
                    'The selected course does not belong ' +
                    'to the selected department.'
            });
        }

        // Midwifery is a two-year diploma program.

        if (
            course.course_code === 'Midwifery' &&
            !['1st Year', '2nd Year'].includes(yearLevel)
        ) {

            return res.status(400).json({
                success: false,
                message:
                    'Midwifery students must be in ' +
                    '1st Year or 2nd Year.'
            });
        }

        // Prevent duplicate login identifiers.

        const duplicate =
            await findDuplicateStudent(
                studentId,
                email
            );

        if (duplicate) {

            return res.status(409).json({
                success: false,
                message:
                    'The Student ID or email is already registered.'
            });
        }

        // Hash temporary password.

        const hashedPassword = await bcrypt.hash(
            temporaryPassword,
            12
        );

        // Create verified student account.
        // Password change is required on first login.

        const result = await db.query(
            `INSERT INTO users (
                full_name,
                email,
                password,
                role,
                student_id,
                course,
                year_level,
                is_verified,
                verification_status,
                must_change_password,
                created_by,
                password_changed_at
             )

             VALUES (
                $1,
                $2,
                $3,
                'Student',
                $4,
                $5,
                $6,
                TRUE,
                'Approved',
                TRUE,
                $7,
                NULL
             )

             RETURNING
                user_id,
                full_name,
                email,
                student_id,
                course,
                year_level,
                role,
                is_verified,
                verification_status,
                must_change_password,
                created_at`,
            [
                fullName,
                email,
                hashedPassword,
                studentId,
                course.course_code,
                yearLevel,
                deanUserId
            ]
        );

        return res.status(201).json({
            success: true,
            message:
                'Student account created successfully. ' +
                'The student must change their temporary ' +
                'password on first login.',

            student: {
                ...result.rows[0],
                department_id: course.department_id,
                department_name: course.department_name,
                course_name: course.course_name
            }
        });

    } catch (err) {

        console.error(
            'Create Student Account Error:',
            err.code || err.name
        );

        if (err.code === '23505') {

            return res.status(409).json({
                success: false,
                message:
                    'The Student ID or email is already registered.'
            });
        }

        return res.status(500).json({
            success: false,
            message: 'Failed to create student account.'
        });
    }
});

// ==========================================
// PUT: UPDATE STUDENT INFORMATION
// ==========================================

router.put('/students/:id', async (req, res) => {

    const studentUserId = req.params.id;

    const departmentId = req.body.department_id;

    const courseId = req.body.course_id;

    const fullName = cleanText(
        req.body.full_name
    );

    const studentId = cleanText(
        req.body.student_id
    );

    const email = cleanText(
        req.body.email
    ).toLowerCase();

    const yearLevel = cleanText(
        req.body.year_level
    );

    if (
        !validId(studentUserId) ||
        !validId(departmentId) ||
        !validId(courseId) ||
        !fullName ||
        !studentId ||
        !email
    ) {

        return res.status(400).json({
            success: false,
            message: 'Please complete all required fields.'
        });
    }

    if (
        fullName.length > 100 ||
        studentId.length > 50 ||
        !validEmail(email)
    ) {

        return res.status(400).json({
            success: false,
            message: 'Invalid student information.'
        });
    }

    // Existing students may not have a year level yet.

    if (
        yearLevel &&
        !VALID_YEAR_LEVELS.includes(yearLevel)
    ) {

        return res.status(400).json({
            success: false,
            message: 'Invalid year level.'
        });
    }

    try {

        // Confirm the new course belongs to the department.

        const course =
            await findDepartmentCourse(
                departmentId,
                courseId
            );

        if (!course) {

            return res.status(400).json({
                success: false,
                message:
                    'The selected course does not belong ' +
                    'to this department.'
            });
        }

        if (
            course.course_code === 'Midwifery' &&
            yearLevel &&
            !['1st Year', '2nd Year'].includes(yearLevel)
        ) {

            return res.status(400).json({
                success: false,
                message:
                    'Midwifery students must be in ' +
                    '1st Year or 2nd Year.'
            });
        }

        // Confirm student belongs to selected department.

        const existing = await db.query(
            `SELECT u.user_id
             FROM users u
             JOIN academic_courses c
                ON LOWER(TRIM(u.course)) =
                   LOWER(TRIM(c.course_code))
             WHERE u.user_id = $1
               AND u.role = 'Student'
               AND c.department_id = $2`,
            [
                studentUserId,
                departmentId
            ]
        );

        if (existing.rows.length === 0) {

            return res.status(404).json({
                success: false,
                message:
                    'Student not found in the selected department.'
            });
        }

        const duplicate =
            await findDuplicateStudent(
                studentId,
                email,
                studentUserId
            );

        if (duplicate) {

            return res.status(409).json({
                success: false,
                message:
                    'The Student ID or email is already in use.'
            });
        }

        // Update student without changing their password,
        // verification status or activity records.

        const result = await db.query(
            `UPDATE users u

             SET
                full_name = $1,
                student_id = $2,
                email = $3,
                course = $4,
                year_level = $5

             WHERE u.user_id = $6
               AND u.role = 'Student'

               AND EXISTS (
                    SELECT 1
                    FROM academic_courses c
                    WHERE LOWER(TRIM(u.course)) =
                          LOWER(TRIM(c.course_code))
                      AND c.department_id = $7
               )

             RETURNING
                user_id,
                full_name,
                student_id,
                email,
                course,
                year_level,
                is_verified,
                verification_status,
                must_change_password`,
            [
                fullName,
                studentId,
                email,
                course.course_code,
                yearLevel || null,
                studentUserId,
                departmentId
            ]
        );

        if (result.rows.length === 0) {

            return res.status(404).json({
                success: false,
                message: 'Student account not found.'
            });
        }

        return res.json({
            success: true,
            message:
                'Student information updated successfully.',
            student: result.rows[0]
        });

    } catch (err) {

        console.error(
            'Update Student Error:',
            err.code || err.name
        );

        if (err.code === '23505') {

            return res.status(409).json({
                success: false,
                message:
                    'The Student ID or email is already in use.'
            });
        }

        return res.status(500).json({
            success: false,
            message: 'Failed to update student information.'
        });
    }
});

// ==========================================
// POST: RESET STUDENT TEMPORARY PASSWORD
// ==========================================

router.post(
    '/students/:id/reset-password',
    async (req, res) => {

        const studentUserId = req.params.id;

        const departmentId =
            req.body.department_id;

        const temporaryPassword =
            req.body.temporary_password;

        if (
            !validId(studentUserId) ||
            !validId(departmentId)
        ) {

            return res.status(400).json({
                success: false,
                message:
                    'Valid student and department IDs are required.'
            });
        }

        if (!validPassword(temporaryPassword)) {

            return res.status(400).json({
                success: false,
                message:
                    'Temporary password must contain at least ' +
                    '8 characters and must not exceed 72 bytes.'
            });
        }

        try {

            // Confirm student belongs to selected department.

            const studentResult = await db.query(
                `SELECT
                    u.user_id,
                    u.full_name,
                    u.student_id,
                    u.password

                 FROM users u

                 JOIN academic_courses c
                    ON LOWER(TRIM(u.course)) =
                       LOWER(TRIM(c.course_code))

                 WHERE u.user_id = $1
                   AND u.role = 'Student'
                   AND c.department_id = $2`,
                [
                    studentUserId,
                    departmentId
                ]
            );

            if (studentResult.rows.length === 0) {

                return res.status(404).json({
                    success: false,
                    message:
                        'Student not found in the selected department.'
                });
            }

            const student = studentResult.rows[0];

            // Prevent reuse of current password.

            const samePassword = await bcrypt.compare(
                temporaryPassword,
                student.password
            );

            if (samePassword) {

                return res.status(400).json({
                    success: false,
                    message:
                        'The temporary password must be different ' +
                        'from the current password.'
                });
            }

            const hashedPassword = await bcrypt.hash(
                temporaryPassword,
                12
            );

            // Reset password and require password change.
            // Conditional update prevents overwriting a password
            // that was changed during this request.

            const result = await db.query(
                `UPDATE users u

                 SET
                    password = $1,
                    must_change_password = TRUE,
                    password_changed_at = CURRENT_TIMESTAMP

                 WHERE u.user_id = $2
                   AND u.role = 'Student'
                   AND u.password = $3

                   AND EXISTS (
                        SELECT 1
                        FROM academic_courses c
                        WHERE LOWER(TRIM(u.course)) =
                              LOWER(TRIM(c.course_code))
                          AND c.department_id = $4
                   )

                 RETURNING
                    user_id,
                    full_name,
                    student_id,
                    must_change_password`,
                [
                    hashedPassword,
                    studentUserId,
                    student.password,
                    departmentId
                ]
            );

            if (result.rows.length === 0) {

                return res.status(409).json({
                    success: false,
                    message:
                        'The student account changed during this ' +
                        'request. Please refresh and try again.'
                });
            }

            return res.json({
                success: true,
                message:
                    'Temporary password reset successfully. ' +
                    'The student must change their password ' +
                    'on the next login.',
                student: result.rows[0]
            });

        } catch (err) {

            console.error(
                'Reset Student Password Error:',
                err.code || err.name
            );

            return res.status(500).json({
                success: false,
                message: 'Failed to reset student password.'
            });
        }
    }
);

// ==========================================
// EXPORT DEAN ROUTER
// ==========================================

module.exports = router;