const multer = require('multer');
const path = require('path');
const fs = require('fs');

// ─── Supabase Storage config ───────────────────────────────────────────────
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://wcdtbehimbvwpxlilrtd.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'maryan';

// Helper to detect video files
function isVideoFile(file, req) {
  if (file.mimetype && file.mimetype.startsWith('video/')) return true;
  const ext = path.extname(file.originalname || '').toLowerCase();
  const videoExts = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.3gp', '.flv', '.wmv', '.ogv', '.ts', '.mts'];
  if (videoExts.includes(ext)) return true;
  if (req && req.body && req.body.content_type === 'video') return true;
  return false;
}

function getContentType(filename, mimetype) {
  if (mimetype && mimetype !== 'application/octet-stream') return mimetype;
  const ext = path.extname(filename || '').toLowerCase();
  const types = {
    '.pdf': 'application/pdf',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.zip': 'application/zip',
  };
  return types[ext] || 'application/octet-stream';
}

// ─── Upload a file buffer to Supabase Storage ─────────────────────────────
async function uploadToSupabase(buffer, storagePath, contentType) {
  if (!SUPABASE_SERVICE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set');
  }
  const url = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${storagePath}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': contentType,
      'x-upsert': 'true',
      'Cache-Control': '3600'
    },
    body: buffer
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Supabase upload failed (${res.status}): ${err}`);
  }

  return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${storagePath}`;
}

// ─── Multer — store to temp disk first, then push to Supabase ─────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const tmpDir = path.join(__dirname, '..', '..', 'uploads', 'tmp');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    cb(null, tmpDir);
  },
  filename: (req, file, cb) => {
    const cleanName = (file.originalname || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${cleanName}`);
  }
});

const fileFilter = (req, file, cb) => {
  if (file.mimetype && (
    file.mimetype.startsWith('video/') ||
    file.mimetype.startsWith('audio/') ||
    file.mimetype.startsWith('image/') ||
    file.mimetype === 'application/pdf'
  )) return cb(null, true);

  const allowedExtensions = /^(pdf|doc|docx|ppt|pptx|xls|xlsx|txt|csv|rtf|mp4|webm|mov|mkv|avi|m4v|3gp|flv|wmv|ogv|ts|mp3|wav|m4a|aac|ogg|zip|rar|7z|tar|gz|png|jpg|jpeg|webp|gif|svg)$/i;
  const ext = path.extname(file.originalname || '').toLowerCase().replace(/^\./, '');
  if (!ext || allowedExtensions.test(ext)) return cb(null, true);
  if (req.body && req.body.content_type === 'video') return cb(null, true);
  cb(new Error(`Faylka .${ext} lama oggola.`));
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 500 * 1024 * 1024 }
});

// ─── After multer saves to disk, push to Supabase and attach supabaseUrl ──
async function pushFileToSupabase(req) {
  if (!req.file) return;

  const file = req.file;
  const isVideo = isVideoFile(file, req) || (req.body && req.body.content_type === 'video');
  let subfolder = 'documents';
  if (isVideo) subfolder = 'videos';
  else if (req.baseUrl && req.baseUrl.includes('messages')) subfolder = 'messages';
  else if ((req.baseUrl && req.baseUrl.includes('submissions')) || (req.path && req.path.includes('submit'))) subfolder = 'submissions';
  else if (file.mimetype && file.mimetype.startsWith('image/')) subfolder = 'covers';

  const storagePath = `uploads/${subfolder}/${file.filename}`;
  const contentType = getContentType(file.originalname, file.mimetype);

  try {
    console.log(`[Supabase] 🚀 Starting upload: ${storagePath}`);
    console.log(`[Supabase] Config: URL=${SUPABASE_URL}, Bucket=${SUPABASE_BUCKET}, HasKey=${!!SUPABASE_SERVICE_KEY}`);
    const buffer = fs.readFileSync(file.path);
    const publicUrl = await uploadToSupabase(buffer, storagePath, contentType);
    // Attach supabase URL to req.file for route handlers
    req.file.supabaseUrl = publicUrl;
    req.file.storagePath = storagePath;
    req.file.subfolder = subfolder;
    console.log(`[Supabase] ✅ Upload SUCCESS: ${publicUrl}`);
  } catch (err) {
    console.error(`[Supabase] ❌ Upload FAILED: ${err.message}`);
    console.error(`[Supabase] ❌ Full error:`, err);
    // Fallback: use local path so the route doesn't crash
    req.file.supabaseUrl = null;
  } finally {
    // Clean up temp file
    try { fs.unlinkSync(file.path); } catch (e) {}
  }
}

// ─── Safe single-field upload — multer + Supabase push ───────────────────
function safeUploadSingle(fieldName) {
  return (req, res, next) => {
    upload.single(fieldName)(req, res, async (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'Faylku wuu ka weyn yahay xadka (ugu badnaan 500MB).' });
          }
          return res.status(400).json({ error: `Upload error: ${err.message}` });
        }
        return res.status(400).json({ error: err.message || 'Khalad ayaa ka dhacay soo gelinta faylka.' });
      }

      if (req.file) {
        await pushFileToSupabase(req);
      }
      next();
    });
  };
}

// ─── Safe flexible upload ─────────────────────────────────────────────────
function safeUploadFlexible() {
  return (req, res, next) => {
    upload.any()(req, res, async (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'Faylku wuu ka weyn yahay xadka (ugu badnaan 500MB).' });
          }
          return res.status(400).json({ error: `Upload error: ${err.message}` });
        }
        return res.status(400).json({ error: err.message || 'Khalad ayaa ka dhacay soo gelinta faylka.' });
      }
      if (req.files && req.files.length > 0) {
        req.file = req.files[0];
        await pushFileToSupabase(req);
      }
      next();
    });
  };
}

module.exports = { upload, safeUploadSingle, safeUploadFlexible, isVideoFile, uploadToSupabase };
