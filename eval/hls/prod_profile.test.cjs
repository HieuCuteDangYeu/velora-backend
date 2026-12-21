'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectProfile, transcodeArguments, orderHlsMasterVariantsHighestFirst } = require('./prod_profile.cjs');

const HD = { width: 1920, height: 1080, fps: 25, hasAudio: true, durationMs: 100_000 };
const SD = { width: 720, height: 576, fps: 25, hasAudio: true, durationMs: 2_000_000 };
const val = (args, flag) => args[args.indexOf(flag) + 1];

test('a 1080p source of 100 s gets the 360/540/720 ladder at 2 s segments', () => {
  const p = selectProfile(HD);
  assert.equal(p.segmentSeconds, 2);
  assert.deepEqual(p.variants.map((v) => [v.name, v.width, v.height, v.bitrateKbps, v.maxrateKbps, v.audioBitrateKbps]),
    [['360p', 640, 360, 750, 950, 96], ['540p', 960, 540, 1400, 1800, 112], ['720p', 1280, 720, 2400, 3100, 128]]);
  assert.equal(p.x264Preset, 'veryfast');
  assert.equal(p.outputFps, 25);
});

test('a source over 180 s uses 4 s segments; a 720x576 source only fits the 360p rung', () => {
  const p = selectProfile(SD);
  assert.equal(p.segmentSeconds, 4);
  assert.deepEqual(p.variants.map((v) => v.name), ['360p']);
});

test('the keyframe interval is fps x segment seconds and a keyframe is forced at every segment boundary', () => {
  for (const seg of [1, 2, 4, 6]) {
    const { args } = transcodeArguments({ inputPath: 'in.mp4', outputDir: 'out', metadata: HD, segmentSeconds: seg });
    assert.equal(val(args, '-g'), String(25 * seg));
    assert.equal(val(args, '-keyint_min'), String(25 * seg));
    assert.equal(val(args, '-force_key_frames'), `expr:gte(t,n_forced*${seg})`);
    assert.equal(val(args, '-hls_time'), String(seg));
    assert.equal(val(args, '-sc_threshold'), '0');
    assert.match(val(args, '-hls_flags'), /independent_segments/);
  }
});

test('the frame rate is capped at 30 and the encoder settings do not change with the segment length', () => {
  const a = transcodeArguments({ inputPath: 'in.mp4', outputDir: 'out', metadata: { ...HD, fps: 60 }, segmentSeconds: 2 }).args;
  assert.equal(val(a, '-r'), '30');
  assert.equal(val(a, '-g'), '60');
  const strip = (args) => args.filter((x, i) => !['-g', '-keyint_min', '-force_key_frames', '-hls_time'].includes(args[i - 1]) && !['-g', '-keyint_min', '-force_key_frames', '-hls_time'].includes(x));
  const s2 = transcodeArguments({ inputPath: 'in.mp4', outputDir: 'out', metadata: HD, segmentSeconds: 2 }).args;
  const s6 = transcodeArguments({ inputPath: 'in.mp4', outputDir: 'out', metadata: HD, segmentSeconds: 6 }).args;
  assert.deepEqual(strip(s2), strip(s6));
});

test('the master playlist is rewritten highest bandwidth first, as the upload step does', () => {
  const master = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-STREAM-INF:BANDWIDTH=930600,RESOLUTION=640x360\n0/stream.m3u8\n\n#EXT-X-STREAM-INF:BANDWIDTH=2780800,RESOLUTION=1280x720\n2/stream.m3u8\n';
  const out = orderHlsMasterVariantsHighestFirst(master);
  assert.ok(out.indexOf('2/stream.m3u8') < out.indexOf('0/stream.m3u8'));
});
