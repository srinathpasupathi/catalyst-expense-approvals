'use strict';
const { createHandler } = require('./lib/app');
const { readConfig } = require('./lib/rules');
const catalyst = require('./lib/store');

module.exports = createHandler({ connect: catalyst.connect, config: readConfig(process.env) });
