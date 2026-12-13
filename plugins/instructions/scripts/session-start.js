#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const rulesPath = path.join(__dirname, '..', 'rules', 'instructions.md');
process.stdout.write(fs.readFileSync(rulesPath, 'utf8'));
