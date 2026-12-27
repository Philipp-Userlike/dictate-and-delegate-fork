'use strict';
// Runs one of the end-to-end tests (DD_TEST, a file) inside the installed app, with the app's own
// modules: what a test takes from ../../src or node_modules comes out of the package.
const Module = require('module');
const path = require('path');
const { app } = require('electron');

const HERE = path.join(__dirname, '..', '..'), APP = app.getAppPath();
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (/^(ws|koffi)$/.test(request)) return resolve.call(this, path.join(APP, 'node_modules', request), parent, ...rest);
  if (/^\.\.?\//.test(request) && parent && parent.filename) {
    const file = path.resolve(path.dirname(parent.filename), request), inSrc = path.relative(path.join(HERE, 'src'), file);
    if (!inSrc.startsWith('..') && !path.isAbsolute(inSrc)) return resolve.call(this, path.join(APP, 'src', inSrc), parent, ...rest);
  }
  return resolve.call(this, request, parent, ...rest);
};
module.exports = require(process.env.DD_TEST);
