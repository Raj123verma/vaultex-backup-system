const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const cron = require('node-cron');
const { exec } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
require('dotenv').config();

const Backup = require('./models/Backup');
const backupRoutes = require('./routes/backup');

const app = express();

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '../public')));

// DB connect
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB connected'))
  .catch(err => console.log('DB Error:', err));

// Routes
app.use('/api/backups', backupRoutes);

// Dashboard
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});


// 🔥 BACKUP DIR (absolute path, works locally and on Railway)
const BACKUP_DIR = path.join(__dirname, '../backups');
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

// 🔥 HELPER (latest file safely)
function getLatestFile() {
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => f !== '.gitkeep')
    .map(f => ({
      name: f,
      time: fs.statSync(path.join(BACKUP_DIR, f)).mtime.getTime()
    }))
    .sort((a, b) => b.time - a.time);

  return files.length > 0 ? files[0].name : null;
}


// 🔥 CRON JOB (every 1 minute)
cron.schedule('* * * * *', async () => {
  console.log("⏳ Checking scheduled backups...");

  try {
    const now = new Date();

    const pendingBackups = await Backup.find({
      status: 'pending',
      scheduledAt: { $lte: now }
    });

    for (let backup of pendingBackups) {

      console.log("⚡ Running scheduled backup:", backup.filename);

      const command = `bash scripts/backup.sh ${backup.filename} ${backup.destination}`;

      exec(command, async (error) => {
        try {
          if (error) {
            await Backup.findByIdAndUpdate(backup._id, { status: 'failed' });
            return;
          }

          const latestFile = getLatestFile();
          if (!latestFile) return;

          const filePath = path.join(BACKUP_DIR, latestFile);

          const fileBuffer = fs.readFileSync(filePath);
          const checksum = crypto.createHash('md5').update(fileBuffer).digest('hex');

          const stats = fs.statSync(filePath);
          const sizeKB = Math.round(stats.size / 1024);

          await Backup.findByIdAndUpdate(backup._id, {
            status: 'completed',
            checksum,
            size: sizeKB,
            completedAt: new Date()
          });

          console.log("✅ Backup completed:", backup.filename);

        } catch (err) {
          await Backup.findByIdAndUpdate(backup._id, { status: 'failed' });
        }
      });
    }

  } catch (err) {
    console.log("Cron Error:", err);
  }

});


// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});