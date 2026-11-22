#!/usr/bin/env node
'use strict';

const { run } = require('../lib/cli/main.js');

process.exitCode = run(process.argv.slice(2));
