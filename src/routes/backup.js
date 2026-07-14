const express = require('express');
const router = express.Router();
const backupController = require('../controllers/backupController');

// Get all backups
router.get('/', backupController.getAllBackups);

// Create backup — immediate (abhi turant run hota hai)
router.post('/create', backupController.createBackup);

// Schedule backup — sirf pending record banata hai
router.post('/schedule', backupController.scheduleBackup);

// Complete a scheduled backup — pending → completed
router.patch('/complete/:id', backupController.completeBackup);

// Point-in-time recovery
router.post('/recovery', backupController.pointInTimeRecovery);

// Delete backup
router.delete('/:id', backupController.deleteBackup);

module.exports = router;