'use strict';
// A damaged stored file must fail only its own request, never crash the server.
// Production incident 7 Dec 2026: "MongoGridFSChunkError: ChunkIsMissing" from
// an unhandled GridFS stream error restarted the API on every photo view.
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { startDb, stopDb } = require('./helpers/memoryDb');

let web, photoSvc, getBuckets, good, broken;

beforeAll(async () => {
  await startDb();
  require('../src/app');                                   // initialises the GridFS buckets
  photoSvc = require('../src/services/photoService');
  ({ getBuckets } = require('../src/config/gridfs'));
  const big = Buffer.alloc(600 * 1024, 7);                  // > 2 chunks of 255 KB
  good = (await photoSvc.storeGenericFile({ buffer: big, originalname: 'ok.pdf', mimetype: 'application/pdf', size: big.length }, 'test', 'u1')).fileId;
  broken = (await photoSvc.storeGenericFile({ buffer: big, originalname: 'bad.pdf', mimetype: 'application/pdf', size: big.length }, 'test', 'u1')).fileId;
  const bucketName = getBuckets().documents.s.options.bucketName;
  const del = await mongoose.connection.db.collection(`${bucketName}.chunks`).deleteOne({ files_id: new mongoose.Types.ObjectId(String(broken)), n: 1 });
  expect(del.deletedCount).toBe(1);

  web = express();
  web.get('/file/:id', async (req, res) => { if (!(await photoSvc.streamGenericFile(req.params.id, res))) res.status(404).end(); });
  web.get('/photo/:id', async (req, res) => { if (!(await photoSvc.streamPhoto(req.params.id, res))) res.status(404).end(); });
});
afterAll(stopDb);

describe('damaged GridFS files', () => {
  it('answer 410 (or cut the response) instead of crashing, and healthy files still stream', async () => {
    const r1 = await request(web).get(`/file/${broken}`).buffer(true).catch(e => ({ aborted: true, e }));
    expect(r1.aborted || r1.status === 410).toBe(true);
    if (!r1.aborted) expect(r1.headers['cache-control']).toBe('no-store');
    // The process is still up: the same request again, then a healthy file.
    const r2 = await request(web).get(`/file/${broken}`).buffer(true).catch(e => ({ aborted: true, e }));
    expect(r2.aborted || r2.status === 410).toBe(true);
    const ok = await request(web).get(`/file/${good}`).buffer(true);
    expect(ok.status).toBe(200);
    expect(ok.body.length || Number(ok.headers['content-length'])).toBeGreaterThan(600 * 1024 - 1);
  });
});
