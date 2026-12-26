'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Transform, pipeline } = require('node:stream');
const multer = require('multer');

const MB = 1024 * 1024;
function mediaLimit(mime, pdfLimit) {
  return mime.startsWith('video/') ? 500 * MB : mime === 'application/pdf' ? pdfLimit : 100 * MB;
}

// Stream directly to private staging with backpressure; never buffer whole files.
// Enforce the type-specific cap before writing the chunk that crosses it.
function limitedMediaStorage({ destination, filename, pdfLimit }) {
  return {
    _handleFile(req, file, cb) {
      destination(req, file, (err, directory) => {
        if (err) return cb(err);
        filename(req, file, (err, name) => {
          if (err) return cb(err);
          const target = path.join(directory, name);
          let size = 0;
          const cap = mediaLimit(file.mimetype, pdfLimit);
          const limiter = new Transform({
            transform(chunk, encoding, done) {
              size += chunk.length;
              done(size > cap ? new multer.MulterError('LIMIT_FILE_SIZE', file.fieldname) : null,
                size > cap ? undefined : chunk);
            }
          });
          // Retain diskStorage's umask-based permissions for later public serving.
          const output = fs.createWriteStream(target, { flags: 'wx' });
          const abort = () => limiter.destroy(new Error('Upload aborted'));
          req.once('aborted', abort);
          pipeline(file.stream, limiter, output, error => {
            req.removeListener('aborted', abort);
            if (error) return fs.unlink(target, () => cb(error));
            cb(null, { destination: directory, filename: name, path: target, size });
          });
        });
      });
    },
    _removeFile(req, file, cb) {
      fs.unlink(file.path, cb);
    }
  };
}

async function readMediaHeader(filename) {
  const handle = await fs.promises.open(filename, 'r');
  try {
    const buffer = Buffer.alloc(32);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

module.exports = { limitedMediaStorage, mediaLimit, readMediaHeader, MB };
