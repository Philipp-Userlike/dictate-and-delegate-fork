'use strict';
// Port of Robots.java. Each assistant looks like what it is: a robot in its own colour, which you
// pick. BUILT_IN is the app's own. The drawings are in icons.js (ROBOTS).

const { ROBOTS, robot } = require('./icons');
const { BUILT_IN } = require('./chat');
const assistants = require('./assistants');
const openrouter = require('./openrouter');
const anthropic = require('./anthropic');

/** How many there are; an image is a number from 0. */
const IMAGES = ROBOTS.length;

/** The colours to pick from, by number; the first is the built-in one's until you choose. */
const COLORS = ['#b79cff', '#6fa8ff', '#ff9d5c', '#4fd1b5', '#ff8fb1', '#d6c95a'];

const key = (assistant, what) => 'robot.' + (assistant + 1) + '.' + what;

const mod = (n, m) => ((n % m) + m) % m;

const chosen = (ctx, assistant, what) => Math.trunc(Number(ctx.prefs.get(key(assistant, what), assistant + 1))) || 0;

/** The robot's number. */
const image = (ctx, assistant) => mod(chosen(ctx, assistant, 'image'), IMAGES);

/** Its colour's number, and the colour itself ("#rrggbb"). */
const colorNumber = (ctx, assistant) => mod(chosen(ctx, assistant, 'color'), COLORS.length);
const color = (ctx, assistant) => COLORS[colorNumber(ctx, assistant)];

/** image, color: numbers. */
function set(ctx, assistant, imageNumber, colorIndex) {
  ctx.prefs.set(key(assistant, 'image'), imageNumber);
  ctx.prefs.set(key(assistant, 'color'), colorIndex);
}

/** The drawing as an SVG's text, in the colour of the text around it. */
const drawable = (ctx, assistant, size) => robot(image(ctx, assistant), size);

/** Those you can choose now: the built-in one, and the connected ones. */
function offered(ctx) {
  const own = openrouter.ready(ctx) || (!(ctx.cloud && ctx.cloud.on()) && anthropic.hasKey(ctx.vault)); // In cloud mode texts go through the cloud.
  return [...(own ? [BUILT_IN] : []), ...assistants.offered(ctx)];
}

/** The colour over another, by so much of it (0 to 1). */
function mix(over, under, share) {
  const part = (c, i) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(part(over, i) * share + part(under, i) * (1 - share)).toString(16).padStart(2, '0')).join('');
}

module.exports = { IMAGES, COLORS, image, color, colorNumber, set, drawable, offered, mix };
