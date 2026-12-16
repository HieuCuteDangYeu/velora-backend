'use strict';
// Loads the production encoder code (profile selection and ffmpeg arguments) straight from the TypeScript
// sources, so the experiments package video with exactly what media-processing-service runs.
// Needs the repository's node_modules (typescript, @nestjs/common): run `pnpm install` at the repo root.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..', '..');
const ALIASES = [
  ['@common/', path.join(ROOT, 'libs/common/src/')],
  ['@processing/', path.join(ROOT, 'apps/media-processing-service/src/')],
];
const ts = require(require.resolve('typescript', { paths: [ROOT] }));

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  for (const [prefix, dir] of ALIASES) {
    if (request.startsWith(prefix)) request = dir + request.slice(prefix.length);
  }
  return origResolve.call(this, request, parent, ...rest);
};
require.extensions['.ts'] = function (module, filename) {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(out.outputText, filename);
};

const SVC = path.join(ROOT, 'apps/media-processing-service/src');
const { SelectReelEncodingProfileUseCase } = require(path.join(SVC, 'application/use-cases/select-reel-encoding-profile.use-case.ts'));
const { buildHlsTranscodeArguments } = require(path.join(SVC, 'infrastructure/services/ffmpeg-arguments.ts'));
const { orderHlsMasterVariantsHighestFirst } = require(path.join(SVC, 'infrastructure/services/hls-master-playlist.ts'));

/** The production defaults: no MEDIA_* override is set, which is what the code ships with. */
function selectProfile(metadata, env = {}) {
  const config = { get: (key) => env[key] };
  return new SelectReelEncodingProfileUseCase(config).execute(metadata);
}

/** The ffmpeg arguments production would run for this source; segmentSeconds overrides the lane default. */
function transcodeArguments({ inputPath, outputDir, metadata, segmentSeconds, env = {} }) {
  const profile = selectProfile(metadata, env);
  if (segmentSeconds !== undefined) profile.segmentSeconds = segmentSeconds;
  return { profile, args: buildHlsTranscodeArguments({ inputPath, outputDir, profile }) };
}

module.exports = { selectProfile, transcodeArguments, orderHlsMasterVariantsHighestFirst };

if (require.main === module && process.argv[2] === 'order-master') {
  // node prod_profile.cjs order-master <master.m3u8>: rewrite the master playlist the way the upload step does.
  const file = process.argv[3];
  fs.writeFileSync(file, orderHlsMasterVariantsHighestFirst(fs.readFileSync(file, 'utf8')));
} else if (require.main === module) {
  const meta = JSON.parse(process.argv[2] || '{"width":1920,"height":1080,"fps":30,"hasAudio":true,"durationMs":100000}');
  const seg = process.argv[3] ? Number(process.argv[3]) : undefined;
  const r = transcodeArguments({ inputPath: 'IN.mp4', outputDir: 'OUT', metadata: meta, segmentSeconds: seg });
  console.log(JSON.stringify({ profile: r.profile, args: r.args }, null, 1));
}
