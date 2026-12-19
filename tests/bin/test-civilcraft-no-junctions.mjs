#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// 2026-12-19: the test runner never makes a junction. When Windows refuses a symlink (EPERM) it stops with a message
// saying how to allow symlinks; a junction holds an absolute path that a recursive delete of the worktree follows.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const DEV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../devshell');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? '  ok   ' : '  FAIL ') + m); };
const src = fs.readFileSync(path.join(DEV, 'test.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
ok(!/junction/i.test(src), 'test.mjs never asks for a junction');
const { symlinkRefused } = await import(pathToFileURL(path.join(DEV, 'test.mjs')).href);
const eperm = Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' });
const win = symlinkRefused(eperm, 'win32');
ok(win !== eperm && /Developer Mode/.test(win.message) && /administrator/.test(win.message), 'Windows EPERM: a clear message on how to allow symlinks');
ok(symlinkRefused(eperm, 'linux') === eperm, 'EPERM elsewhere: the original error');
const exist = Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
ok(symlinkRefused(exist, 'win32') === exist, 'other errors on Windows: the original error');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
