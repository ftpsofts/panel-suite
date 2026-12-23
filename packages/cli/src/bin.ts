#!/usr/bin/env node
import { runCliAsync } from './cli.js';

const res = await runCliAsync(process.argv.slice(2), process.cwd());
if (res.stdout) process.stdout.write(res.stdout + '\n');
if (res.stderr) process.stderr.write(res.stderr + '\n');
process.exit(res.exitCode);
