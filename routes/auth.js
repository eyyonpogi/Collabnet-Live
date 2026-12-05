const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');

// ==========================================
// JWT CONFIGURATION
// ==========================================

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET is missing from environment variables.');
}

// ==========================================
// HELPER: DASHBOARD REDIRECTION
// ==========================================

function getRedirectUrl(user) {
  if (user.must_change_password === true) {
    return '/change_password.html';
  }

  switch (user.role) {
    case 'Admin':
    case 'Extension Director':
      return '/admin_dashboard.html';

    case 'Agency Admin':
    case 'LGU Coordinator':
    case 'LGU':
      return '/lgu_dashboard.html';

    case 'Dean':
      return '/dean_select_department.html';

    case 'Student':
      return '/student_dashboard.html';

    default:
      return null;
  }
}

// ==========================================
// HELPER: GENERATE JWT TOKEN
// ==========================================

function generateToken(user) {
  return jwt.sign(
    {
      user_id: user.user_id,
      full_name: user.full_name,
      email: user.email,
      role: user.role,
      password_setup: user.must_change_password === true
    },
    JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: user.must_change_password ? '15m' : '24h'
    }
  );
}

// ==========================================
// LOGIN ENDPOINT
// ==========================================

router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (
    typeof email !== 'string' ||
    typeof password !== 'string' ||
    !email.trim() ||
    !password
  ) {
    return res.status(400).json({
      success: false,
      message: 'Email/Student ID and password are required.'
    });
  }

  const cleanInput = email.trim().toLowerCase();

  try {
    const query = `
      SELECT
        user_id,
        full_name,
        email,
        role,
        student_id,
        course,
        year_level,
        is_verified,
        verification_status,
        password,
        must_change_password
      FROM users
      WHERE LOWER(email) = $1
         OR LOWER(student_id) = $1
    `;

    const { rows } = await pool.query(query, [cleanInput]);

    if (rows.length !== 1) {
      return res.status(401).json({
        success: false,
        message: 'Invalid Email/Student ID or password.'
      });
    }

    const user = rows[0];

    if (!user.password) {
      return res.status(400).json({
        success: false,
        message: 'Account setup incomplete. Missing password.'
      });
    }

    const validPassword = await bcrypt.compare(
      password,
      user.password
    );

    if (!validPassword) {
      return res.status(401).json({
        success: false,
        message: 'Invalid Email/Student ID or password.'
      });
    }

    // Preserve existing student verification.
    if (
      user.role === 'Student' &&
      (
        user.is_verified === false ||
        user.is_verified === 'false'
      )
    ) {
      return res.status(403).json({
        success: false,
        message:
          'Your account is pending official enrollment verification.'
      });
    }

    // Determine the appropriate dashboard.
    const redirectUrl = getRedirectUrl(user);

    if (!redirectUrl) {
      return res.status(403).json({
        success: false,
        message: 'Unrecognized account role.'
      });
    }

    // Generate authentication token.
    const token = generateToken(user);

    return res.json({
      success: true,

      message: user.must_change_password
        ? 'Please change your temporary password to continue.'
        : 'Login successful!',

      token: token,

      user: {
        user_id: user.user_id,
        full_name: user.full_name,
        email: user.email,
        role: user.role,
        student_id: user.student_id,
        course: user.course,
        year_level: user.year_level,
        is_verified: user.is_verified,
        verification_status: user.verification_status,
        must_change_password: user.must_change_password
      },

      must_change_password: user.must_change_password,

      redirectUrl: redirectUrl
    });

  } catch (err) {
    console.error('Login Server Error:', err);

    return res.status(500).json({
      success: false,
      message: 'Unable to process login. Please try again.'
    });
  }
});

// ==========================================
// PUBLIC REGISTRATION - DISABLED
// ==========================================

router.post('/register', (req, res) => {
  return res.status(403).json({
    success: false,
    message:
      'Public registration is disabled. ' +
      'Students must visit their respective College Dean ' +
      'to request a CollabNet account.'
  });
});

// ==========================================
// CHANGE PASSWORD ENDPOINT
// ==========================================

router.post('/change-password', async (req, res) => {

  // Extract JWT token.
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.'
    });
  }

  const token = authHeader.split(' ')[1];

  let decoded;

  // Verify authentication token.
  try {
    decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256']
    });
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired session. Please log in again.'
    });
  }

  const {
    current_password,
    new_password,
    confirm_password
  } = req.body;

  // Validate required fields.
  if (
    typeof current_password !== 'string' ||
    typeof new_password !== 'string' ||
    typeof confirm_password !== 'string' ||
    !current_password ||
    !new_password ||
    !confirm_password
  ) {
    return res.status(400).json({
      success: false,
      message: 'All password fields are required.'
    });
  }

  // Validate password length.
  if (new_password.length < 8) {
    return res.status(400).json({
      success: false,
      message: 'New password must contain at least 8 characters.'
    });
  }

  // Prevent bcrypt password truncation.
  if (Buffer.byteLength(new_password, 'utf8') > 72) {
    return res.status(400).json({
      success: false,
      message: 'New password must not exceed 72 bytes.'
    });
  }

  // Confirm new password.
  if (new_password !== confirm_password) {
    return res.status(400).json({
      success: false,
      message: 'New passwords do not match.'
    });
  }

  try {
    // Retrieve current user information.
    const { rows } = await pool.query(
      `
        SELECT
          user_id,
          full_name,
          password,
          role,
          is_verified,
          must_change_password,
          password_changed_at
        FROM users
        WHERE user_id = $1
      `,
      [decoded.user_id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Account not found.'
      });
    }

    const user = rows[0];

    // Reject previously used temporary sessions.
    if (
      decoded.password_setup === true &&
      user.must_change_password !== true
    ) {
      return res.status(401).json({
        success: false,
        message: 'Temporary session expired. Please log in again.'
      });
    }

    // Reject sessions issued before the last password change.
    if (
      user.password_changed_at &&
      (
        !decoded.iat ||
        decoded.iat <
          Math.floor(
            new Date(user.password_changed_at).getTime() / 1000
          )
      )
    ) {
      return res.status(401).json({
        success: false,
        message: 'Your session has expired. Please log in again.'
      });
    }

    // Preserve student verification requirements.
    if (
      user.role === 'Student' &&
      user.is_verified === false
    ) {
      return res.status(403).json({
        success: false,
        message: 'Your account is pending verification.'
      });
    }

    // Verify current or temporary password.
    const validCurrentPassword = await bcrypt.compare(
      current_password,
      user.password
    );

    if (!validCurrentPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current password is incorrect.'
      });
    }

    // Prevent reuse of current password.
    const samePassword = await bcrypt.compare(
      new_password,
      user.password
    );

    if (samePassword) {
      return res.status(400).json({
        success: false,
        message:
          'Your new password must be different from your current password.'
      });
    }

    // Hash the new password.
    const hashedPassword = await bcrypt.hash(
      new_password,
      12
    );

    // Update password and remove mandatory change requirement.
    const result = await pool.query(
      `
        UPDATE users
        SET
          password = $1,
          must_change_password = FALSE,
          password_changed_at = CURRENT_TIMESTAMP
        WHERE user_id = $2
          AND password = $3
        RETURNING user_id
      `,
      [
        hashedPassword,
        user.user_id,
        user.password
      ]
    );

    if (result.rowCount !== 1) {
      return res.status(409).json({
        success: false,
        message: 'Account credentials changed. Please log in again.'
      });
    }

    return res.json({
      success: true,
      message:
        'Password changed successfully! Please log in using your new password.',
      redirectUrl: '/index.html'
    });

  } catch (err) {
    console.error('Change Password Error:', err);

    return res.status(500).json({
      success: false,
      message: 'Unable to change password. Please try again.'
    });
  }
});

// ==========================================
// LOGOUT ENDPOINT
// ==========================================

router.get('/logout', (req, res) => {
  return res.json({
    success: true,
    message: 'Logged out successfully!'
  });
});

module.exports = router;