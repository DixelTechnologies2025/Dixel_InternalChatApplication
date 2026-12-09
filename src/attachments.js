const express = require('express');
const db = require('./db');

const MAX_FILE_BYTES = 10 * 1024 * 1024;   // 10 MB
const MAX_VOICE_MS = 10 * 60 * 1000;
const MAX_CAPTION = 500;
const VIDEO_MIME_BY_EXT = {
  mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo',
  mkv: 'video/x-matroska', webm: 'video/webm', '3gp': 'video/3gpp', m4v: 'video/mp4',
};
const BLOCKED_EXT = new Set(['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'vbs', 'vbe', 'js', 'jse',
  'jar', 'ps1', 'dll', 'apk', 'reg', 'lnk', 'hta', 'html', 'htm', 'svg']);
const INLINE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav',
  ...Object.values(VIDEO_MIME_BY_EXT)]);

const rawBody = express.raw({ type: () => true, limit: MAX_FILE_BYTES + 1024 });
function parseUpload(req, res, next) {
  rawBody(req, res, (error) => {
    if (!error) return next();
    if (error.type === 'entity.too.large') return res.status(413).json({ message: 'Files can be up to 10 MB.' });
    return next(error);
  });
}

function sniff(d, name) {
  const ascii = (a, b) => d.toString('latin1', a, b);
  const ext = (String(name || '').split('.').pop() || '').toLowerCase();
  const videoMime = VIDEO_MIME_BY_EXT[ext];
  if (d.length >= 3 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff) return 'image/jpeg';
  if (d.length >= 8 && d.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (d.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (d.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (d.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') return 'video/x-msvideo';
  if (d.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  if (d.length >= 4 && d[0] === 0x1a && d[1] === 0x45 && d[2] === 0xdf && d[3] === 0xa3) return videoMime || 'audio/webm';
  if (d.length >= 4 && ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (d.length >= 12 && ascii(4, 8) === 'ftyp') return videoMime || 'audio/mp4';
  if (d.length >= 3 && (ascii(0, 3) === 'ID3' || (d[0] === 0xff && (d[1] & 0xe0) === 0xe0))) return 'audio/mpeg';
  return null;
}

function cleanName(value) {
  const name = String(value || '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return name || 'file';
}

function readUpload(req) {
  const data = req.body;
  if (!Buffer.isBuffer(data) || data.length === 0) return { error: { status: 400, message: 'Choose a file to send.' } };
  if (data.length > MAX_FILE_BYTES) return { error: { status: 413, message: 'Files can be up to 10 MB.' } };
  const caption = String(req.query.caption || '').replace(/\r\n/g, '\n').trim();
  if (caption.length > MAX_CAPTION) return { error: { status: 400, message: `Captions can be up to ${MAX_CAPTION} characters.` } };
  let kind; let mime; let durationMs = null; let name = cleanName(req.query.name);
  const detected = sniff(data, name);

  if (req.query.kind === 'voice') {
    if (!detected || !detected.startsWith('audio/')) return { error: { status: 415, message: 'This is not a valid voice recording.' } };
    kind = 'voice'; mime = detected;
    durationMs = Math.min(Math.max(parseInt(req.query.duration, 10) || 0, 0), MAX_VOICE_MS);
    name = 'Voice message';
  } else {
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (name.includes('.') && BLOCKED_EXT.has(ext)) return { error: { status: 415, message: 'This file type is not allowed.' } };
    if (detected && detected.startsWith('image/')) { kind = 'image'; mime = detected; }
    else if (detected && detected.startsWith('video/')) { kind = 'video'; mime = detected; }
    else { kind = 'file'; mime = 'application/octet-stream'; }
  }
  const meta = { kind, name, mime, size: data.length, durationMs };
  return { data, caption, kind, name, mime, durationMs, meta, json: JSON.stringify(meta) };
}

function parseAttachment(json) {
  if (!json) return null;
  try {
    const a = JSON.parse(json);
    return { kind: a.kind, name: a.name, mime: a.mime, size: a.size, durationMs: a.durationMs || null };
  } catch (e) { return null; }
}

async function groupAttachmentMap(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const rows = await db.prepare(`SELECT id, attachment_json FROM group_messages WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  rows.forEach((row) => out.set(row.id, parseAttachment(row.attachment_json)));
  return out;
}

// GET /api/attachments/:scope/:messageId   (scope = direct | group)
const router = express.Router();
router.get('/attachments/:scope/:messageId', async (req, res) => {
  const messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(messageId) || messageId < 1) return res.status(404).json({ message: 'File not found.' });
  let row;
  if (req.params.scope === 'direct') {
    row = await db.prepare(`SELECT f.* FROM direct_message_files f
      JOIN messages m ON m.id = f.message_id JOIN conversations c ON c.id = m.conversation_id
      WHERE f.message_id = ? AND (c.user_a = ? OR c.user_b = ?)`).get(messageId, req.user.id, req.user.id);
  } else if (req.params.scope === 'group') {
    row = await db.prepare(`SELECT f.* FROM group_message_files f
      JOIN group_messages m ON m.id = f.message_id
      JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = ?
      WHERE f.message_id = ?`).get(req.user.id, messageId);
  }
  if (!row) return res.status(404).json({ message: 'File not found.' });

  const data = Buffer.from(row.data);
  const ext = (String(row.file_name).split('.').pop() || '').toLowerCase();
    const isPdf = ext === 'pdf' && data.subarray(0, 1024).includes('%PDF'); // real PDFs can be opened with "View"
  const mime = isPdf ? 'application/pdf' : row.mime === 'application/octet-stream' ? VIDEO_MIME_BY_EXT[ext] || row.mime : row.mime;
  const inline = (INLINE_MIME.has(mime) || isPdf) && req.query.download !== '1';
  const ascii = row.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.set({
    'Content-Type': isPdf || INLINE_MIME.has(mime) ? mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
    // Chrome's PDF viewer does not work inside a CSP sandbox, so PDFs opened with "View" get a locked-down policy without it.
    'Content-Security-Policy': isPdf && inline ? "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'" : "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
    'Accept-Ranges': 'bytes',
  });
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('Range') || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? parseInt(range[1], 10) : Math.max(data.length - parseInt(range[2], 10), 0);
    let end = range[1] && range[2] ? parseInt(range[2], 10) : data.length - 1;
    end = Math.min(end, data.length - 1);
    if (start > end || start >= data.length) return res.status(416).set('Content-Range', `bytes */${data.length}`).end();
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1) });
    return res.end(data.subarray(start, end + 1));
  }
  res.set('Content-Length', String(data.length));
  res.end(data);
});

module.exports = { router, parseUpload, readUpload, parseAttachment, groupAttachmentMap, MAX_FILE_BYTES };