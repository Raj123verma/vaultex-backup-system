const Backup = require('../models/Backup');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const archiver = require('archiver');
const { fork } = require('child_process');

// Helper: latest backup file dhundho
function getLatestFile(filename) {
  if (!fs.existsSync('./backups')) return null;
  const files = fs.readdirSync('./backups')
    .filter(f => f.startsWith(filename))
    .map(f => ({
      name: f,
      time: fs.statSync(path.join('./backups', f)).mtime.getTime()
    }))
    .sort((a, b) => b.time - a.time);
  return files.length > 0 ? files[0].name : null;
}

// Get all backups
exports.getAllBackups = async (req, res) => {
  try {
    const backups = await Backup.find().sort({ scheduledAt: -1 });
    res.json(backups);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching backups' });
  }
};

// Create backup — child process se
exports.createBackup = async (req, res) => {
  try {
    const { filename, destination } = req.body;

    // Check karo destination exist karta hai ya nahi
    if (!fs.existsSync(destination)) {
      const backup = new Backup({
        filename,
        destination,
        status: 'failed',
        scheduledAt: new Date(),
        completedAt: new Date()
      });
      await backup.save();
      return res.json({ message: 'Backup failed! Source path does not exist.', backupId: backup._id });
    }

    const backup = new Backup({
      filename,
      destination,
      status: 'running',
      scheduledAt: new Date()
    });
    await backup.save();

    // Backup dir banao
    const backupDir = './backups';
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir);

    const date = new Date().toISOString().replace(/[:.]/g, '-');
    const zipFilename = `${filename}_${date}.zip`;
    const zipPath = path.join(backupDir, zipFilename);

    // Child process fork karo
    const workerPath = path.join(__dirname, '../workers/backupWorker.js');
    const child = fork(workerPath);

    // Worker ko kaam bhejo
    child.send({ filename, destination, zipPath, backupId: backup._id.toString() });

    // Worker ka response suno
    child.on('message', async (result) => {
      if (result.success) {
        const fileBuffer = fs.readFileSync(zipPath);
        const checksum = crypto.createHash('md5').update(fileBuffer).digest('hex');
        const stats = fs.statSync(zipPath);
        const sizeKB = Math.round(stats.size / 1024) || 1;

        await Backup.findByIdAndUpdate(backup._id, {
          status: 'completed',
          checksum,
          size: sizeKB,
          completedAt: new Date()
        });
      } else {
        await Backup.findByIdAndUpdate(backup._id, {
          status: 'failed',
          completedAt: new Date()
        });
      }
      child.kill();
    });

    child.on('error', async () => {
      await Backup.findByIdAndUpdate(backup._id, { status: 'failed' });
    });

    res.json({ message: 'Backup started!', backupId: backup._id });

  } catch (err) {
    res.status(500).json({ message: 'Error creating backup' });
  }
};

// Schedule backup
exports.scheduleBackup = async (req, res) => {
  try {
    const { filename, destination, scheduledAt } = req.body;
    const backup = new Backup({
      filename,
      destination,
      status: 'pending',
      scheduledAt: new Date(scheduledAt)
    });
    await backup.save();
    res.json({ message: 'Backup scheduled!', backupId: backup._id });
  } catch (err) {
    res.status(500).json({ message: 'Error scheduling backup' });
  }
};

// Complete scheduled backup
exports.completeBackup = async (req, res) => {
  try {
    const backup = await Backup.findById(req.params.id);
    if (!backup) return res.status(404).json({ message: 'Backup not found' });

    if (!fs.existsSync(backup.destination)) {
      await Backup.findByIdAndUpdate(req.params.id, { status: 'failed', completedAt: new Date() });
      return res.json({ message: 'Backup failed - path not found' });
    }

    const backupDir = './backups';
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir);

    const date = new Date().toISOString().replace(/[:.]/g, '-');
    const zipPath = path.join(backupDir, `${backup.filename}_${date}.zip`);

    const workerPath = path.join(__dirname, '../workers/backupWorker.js');
    const child = fork(workerPath);

    child.send({ filename: backup.filename, destination: backup.destination, zipPath, backupId: backup._id.toString() });

    child.on('message', async (result) => {
      if (result.success) {
        const fileBuffer = fs.readFileSync(zipPath);
        const checksum = crypto.createHash('md5').update(fileBuffer).digest('hex');
        const stats = fs.statSync(zipPath);
        const sizeKB = Math.round(stats.size / 1024) || 1;

        await Backup.findByIdAndUpdate(req.params.id, {
          status: 'completed',
          checksum,
          size: sizeKB,
          completedAt: new Date()
        });
      } else {
        await Backup.findByIdAndUpdate(req.params.id, { status: 'failed', completedAt: new Date() });
      }
      child.kill();
    });

    res.json({ message: 'Scheduled backup started!' });

  } catch (err) {
    res.status(500).json({ message: 'Error completing backup' });
  }
};

// Binary search recovery
exports.pointInTimeRecovery = async (req, res) => {
  try {
    const { timestamp } = req.body;
    const targetTime = new Date(timestamp);

    const backups = await Backup.find({ status: 'completed' }).sort({ completedAt: 1 });

    if (backups.length === 0) {
      return res.status(404).json({ message: 'No completed backups found' });
    }

    let low = 0, high = backups.length - 1, result = null;

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const midTime = new Date(backups[mid].completedAt);

      if (midTime <= targetTime) {
        result = backups[mid];
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (result) {
      res.json({ message: 'Recovery point found', backup: result });
    } else {
      res.status(404).json({ message: 'No backup found for given timestamp' });
    }

  } catch (err) {
    res.status(500).json({ message: 'Error during recovery' });
  }
};

// Delete backup
exports.deleteBackup = async (req, res) => {
  try {
    await Backup.findByIdAndDelete(req.params.id);
    res.json({ message: 'Backup deleted' });
  } catch (err) {
    res.status(500).json({ message: 'Error deleting backup' });
  }
};