const { execFile } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { FieldValue } = require('firebase-admin/firestore');
const { can, companyActor, fail } = require('./companyActor');

const run = promisify(execFile);
const LIMIT_SECONDS = 30;
const MAX_UPLOAD = 60 * 1024 * 1024;
const types = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

function durationFromProbe(stderr) {
  const match = stderr.match(/Duration: (\d+):(\d{2}):(\d{2}\.\d+),/);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

async function prepareJobVideo(input, output, thumbnail, binary = require('ffmpeg-static')) {
  const common = ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file,pipe'];
  const source = ['-format_whitelist', 'mov,matroska,webm', '-i', input];
  const options = { timeout: 55000, maxBuffer: 512 * 1024 };
  // Reading the header separately lets us reject a long video before doing the encode.
  let probe;
  try {
    await run(binary, [...common, ...source], options);
  } catch (error) {
    probe = error.stderr;
  }
  const duration = durationFromProbe(probe || '');
  if (!duration || !/Stream #0:\d+.*: Video:/.test(probe || '')) {
    fail('invalid-argument', 'Choose a playable MP4, MOV, or WebM video.');
  }
  if (duration > LIMIT_SECONDS) fail('invalid-argument', 'Choose a video that is 30 seconds or shorter.');
  try {
    await run(binary, [...common, '-v', 'error', ...source, '-map', '0:V:0', '-map', '0:a:0?',
      '-map_metadata', '-1', '-map_chapters', '-1', '-t', String(LIMIT_SECONDS),
      '-vf', 'fps=30,scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
      '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-crf', '23', '-maxrate', '2M', '-bufsize', '4M',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-b:a', '96k', '-movflags', '+faststart', output], options);
    await run(binary, [...common, '-v', 'error', '-i', output, '-frames:v', '1', thumbnail], options);
  } catch (error) {
    if (error.killed) fail('deadline-exceeded', 'This video took too long to process. Try a smaller clip.');
    fail('invalid-argument', 'This video could not be played. Export it and try again.');
  }
  return Math.round(duration * 1000);
}

function createJobVideoProcessor(db, storageBucket) {
  return async ({ data }) => {
    const path = data.name || '';
    const match = /^companies\/([^/]+)\/workOrders\/([^/]+)\/videoUploads\/([^/]+)\/([^/]+)$/.exec(path);
    if (!match) return;
    const [, companyId, jobId, uid, videoId] = match;
    const job = db.collection('companies').doc(companyId).collection('workOrders').doc(jobId);
    const record = job.collection('videos').doc(videoId);
    const status = job.collection('videoUploads').doc(videoId);
    const bucket = storageBucket(data.bucket);
    const source = bucket.file(path, { generation: data.generation });
    const statusFields = { uploadedBy: uid, updatedAt: FieldValue.serverTimestamp() };
    const caption = typeof data.metadata?.caption === 'string' ? data.metadata.caption.trim() : '';
    const authorize = async (reader) => {
      const actor = await companyActor(db, reader, companyId, uid, {}, { allowPlatformAdmin: false });
      const snapshot = await reader.get(job);
      if (!snapshot.exists) fail('not-found', 'The job could not be found.');
      if (!can(actor, '20') && snapshot.data()?.createdByUserId !== uid) {
        fail('permission-denied', 'You need access to add a video to this job.');
      }
    };
    const folder = `${job.path}/videos/${uid}/${videoId}`;
    let workdir;
    try {
      if ((await status.get()).exists) return;
      await authorize({ get: (ref) => ref.get() });
      if ([...caption].length > 250) fail('invalid-argument', 'Use a caption of 250 characters or fewer.');
      const size = Number(data.size);
      if (!types.has(data.contentType) || !size || size > MAX_UPLOAD) {
        fail('invalid-argument', 'Choose an MP4, MOV, or WebM video up to 60 MB.');
      }
      workdir = await mkdtemp(join(tmpdir(), 'job-video-'));
      const input = join(workdir, 'input');
      const output = join(workdir, 'video.mp4');
      const preview = join(workdir, 'preview.jpg');
      await source.download({ destination: input });
      const durationMillis = await prepareJobVideo(input, output, preview);
      // Only the Admin SDK writes these outputs. Do not add download tokens.
      const put = async (path, file, contentType) => {
        try {
          await bucket.file(`${folder}/${path}`).save(await readFile(file), {
            resumable: false, preconditionOpts: { ifGenerationMatch: 0 },
            metadata: { contentType, cacheControl: 'private, no-store' },
          });
        } catch (error) {
          if (Number(error.code) !== 412) throw error;
        }
      };
      await Promise.all([put('video.mp4', output, 'video/mp4'), put('preview.jpg', preview, 'image/jpeg')]);
      await db.runTransaction(async (transaction) => {
        await authorize(transaction);
        const saved = await transaction.get(status);
        if (saved.exists) return;
        transaction.create(record, { uploadedBy: uid, caption, durationMillis, createdAt: FieldValue.serverTimestamp() });
        transaction.create(status, { ...statusFields, state: 'ready' });
      });
    } catch (error) {
      const safe = ['invalid-argument', 'deadline-exceeded', 'permission-denied'].includes(error.code);
      if (!safe) console.error('Job video processing failed', { companyId, jobId, videoId, code: error.code, message: error.message });
      await db.runTransaction(async (transaction) => {
        const saved = await transaction.get(status);
        if (!saved.exists) transaction.create(status, { ...statusFields, state: 'failed',
          message: safe ? error.message : 'Could not process this video. Try uploading it again.' });
      });
    } finally {
      await Promise.allSettled([source.delete({ ignoreNotFound: true }), workdir && rm(workdir, { recursive: true, force: true })]);
    }
  };
}

module.exports = { createJobVideoProcessor, durationFromProbe, prepareJobVideo };
