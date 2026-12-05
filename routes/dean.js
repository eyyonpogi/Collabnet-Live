const express = require('express');
const router = express.Router();

const {
    verifyToken,
    requireRole
} = require('../middleware/auth');

// Protect all Dean endpoints.
router.use(
    verifyToken,
    requireRole('Dean')
);

// Temporary endpoint for testing.
router.get('/health', (req, res) => {

    res.json({
        success: true,
        message: 'Dean API is working.',
        user: {
            user_id: req.user.user_id,
            full_name: req.user.full_name,
            role: req.user.role
        }
    });
});

module.exports = router;