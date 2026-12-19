const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, rm, stat } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { durationFromProbe, prepareJobVideo } = require('./jobVideos');

test('parses video durations and rejects missing timing information', () => {
  assert.equal(durationFromProbe('  Duration: 00:00:30.00, start: 0.0'), 30);
  assert.equal(durationFromProbe('Duration: 00:01:00.12, start: 2.0'), 60.12);
  assert.equal(durationFromProbe('Duration: N/A, bitrate: N/A'), null);
});

const binary = process.env.JOB_VIDEO_TEST_FFMPEG;
test('exports a cross-platform clip with audio and rejects a clip longer than thirty seconds', { skip: !binary }, async () => {
  const work = await mkdtemp(join(tmpdir(), 'job-video-test-'));
  const run = promisify(execFile);
  const short = join(work, 'original.mov');
  const long = join(work, 'over-limit.mp4');
  const video = join(work, 'video.mp4');
  const preview = join(work, 'preview.jpg');
  const make = (target, duration) => run(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:160x90:rate=12',
    '-f', 'lavfi', '-i', 'sine=frequency=480', '-t', String(duration), '-c:v', 'libx264', '-c:a', 'aac', target]);
  try {
    await make(short, 2);
    await make(long, 31);
    assert.equal(await prepareJobVideo(short, video, preview, binary), 2000);
    assert.ok((await stat(preview)).size > 0);
    const result = await run(binary, ['-hide_banner', '-i', video, '-f', 'null', '-']);
    assert.match(result.stderr, /Video: h264/);
    assert.match(result.stderr, /Audio: aac/);
    await assert.rejects(() => prepareJobVideo(long, video, preview, binary), /30 seconds or shorter/);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
