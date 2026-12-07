'use strict';
// Stream a GridFS file to an HTTP response without risking the process.
//
// A GridFS read stream emits 'error' when a stored file is damaged (e.g.
// "ChunkIsMissing") or vanishes mid-read. Piping it with no 'error' listener
// makes Node throw an unhandled 'error' event, which crashes the whole server
// (seen in production on 7 Dec 2026: one damaged photo took the API down every
// time someone opened that asset). Here a failure only affects that request.

const damaged = new Set();   // log each damaged file once per process, not on every request

function pipeGridFS(bucket, fileId, res, label = 'file') {
  const stream = bucket.openDownloadStream(fileId);
  stream.on('error', (err) => {
    const key = String(fileId);
    if (!damaged.has(key)) {
      damaged.add(key);
      console.error(`[gridfs] cannot read ${label} ${key} in "${bucket.s?.options?.bucketName || 'bucket'}": ${err.code || err.name}: ${err.message}`);
    }
    if (!res.headersSent) {
      // Drop the file headers set by the caller (type, length, long-lived caching) before answering.
      for (const h of ['Content-Type', 'Content-Length', 'Content-Disposition', 'Cache-Control']) res.removeHeader(h);
      res.set('Cache-Control', 'no-store');
      res.status(410).json({ error: 'This file is damaged and cannot be opened. Please upload it again.', code: 'FILE_DAMAGED' });
    } else {
      res.destroy(err);   // part of the file was already sent: end this response only
    }
  });
  res.on('close', () => stream.destroy());   // client went away: stop reading from the database
  stream.pipe(res);
  return stream;
}

module.exports = { pipeGridFS };
