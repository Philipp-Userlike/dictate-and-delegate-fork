'use strict';
// Port of SoundFile.java. A recording's sound as a file (FLAC: nothing is lost, about half the size),
// to save it, or for an assistant. Whoever asks for the file deletes it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { tr } = require('./util');
const flac = require('./flac');
const { BYTES_PER_SECOND } = require('./audio-files');
const { clock } = require('./chat-row');

const TYPE = 'audio/flac';
/** What an assistant's service takes. */
const MOST = 90_000_000;

const GONE = "The sound of this recording isn't kept any more.";

/** "31:02" */
function length(ctx, id) {
  try {
    const pcm = ctx.archive.get(id);
    return clock(pcm ? (fs.statSync(pcm).size * 1000) / BYTES_PER_SECOND : 0);
  } catch {
    return '?';
  }
}

/** Resolves the file's path, in a folder of its own. */
async function make(ctx, id) {
  const pcm = ctx.archive.get(id);
  if (!pcm) throw new Error(tr(GONE));
  const e = ctx.history.get(id), d = new Date(e ? e.created() : fs.statSync(pcm).mtimeMs), two = (n) => String(n).padStart(2, '0');
  const name = `recording-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.flac`;
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dd-sound-')), out = path.join(dir, name);
  try {
    await fs.promises.writeFile(out, await flac.encodeInBackground(await fs.promises.readFile(pcm)), { mode: 0o600 });
  } catch (ex) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw ex;
  }
  return out;
}

/** The file goes, with its folder. */
function done(file) {
  if (file) fs.rmSync(path.dirname(file), { recursive: true, force: true });
}

module.exports = { TYPE, MOST, length, make, done };
