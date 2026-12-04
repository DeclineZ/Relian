import multer from 'multer';
import { config } from '../config.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const isPdf = file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname);
    cb(isPdf ? null : Object.assign(new Error('Only PDF files are allowed.'), { status: 400 }), isPdf);
  },
});

/** Single PDF in field "pdf", kept in memory (it is stored in the database after indexing). */
export function uploadPdf(req, res, next) {
  upload.single('pdf')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `File too large. Maximum size is ${config.maxUploadMb} MB.` });
    }
    if (err) return res.status(err.status ?? 400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No PDF uploaded (form field "pdf").' });
    if (req.file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return res.status(400).json({ error: 'That file is not a valid PDF.' });
    }
    // multer decodes multipart filenames as latin1; restore UTF-8 (Thai filenames).
    req.file.originalname = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    next();
  });
}

export const isValidId = (id) => typeof id === 'string' && /^[\w-]{1,100}$/.test(id);
