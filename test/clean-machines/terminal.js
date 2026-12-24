// One terminal that stays open, as the page asks: Windows PowerShell on
// Windows, zsh on macOS, bash elsewhere. Each block is run in the same shell,
// so what one block keeps in a variable is there for the next. Nobody sits at
// it: a question gets an empty answer, as if Enter were pressed.

import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

import { start, stop } from './hub.js';

export const windows = process.platform === 'win32';

// Each waits for the next numbered file, runs it, and says that it is done.
const POWERSHELL = `chcp.com 437 > $null
for ($bobo_n = 1; ; $bobo_n++) {
  while (-not (Test-Path "$env:BOBO_TYPED\\$bobo_n")) { Start-Sleep -Milliseconds 100 }
  $global:LASTEXITCODE = 0
  try { Invoke-Expression ([IO.File]::ReadAllText("$env:BOBO_TYPED\\$bobo_n")) | Out-Default } catch { $_ | Out-Default; $global:LASTEXITCODE = 1 }
  [Console]::Out.WriteLine("<<done $bobo_n $LASTEXITCODE>>")
}`;
const SH = `bobo_n=1; while :; do
  while [ ! -e "$BOBO_TYPED/$bobo_n" ]; do sleep 0.1; done
  . "$BOBO_TYPED/$bobo_n"; echo "<<done $bobo_n $?>>"; bobo_n=$((bobo_n + 1))
done`;

/** Keys and tokens cut short. They end with this run, but a log is no place for one. */
const covered = (text) => text.replace(/(bobo_|\b)([\w-]{6})[\w-]{26,}/g, '$1$2...');

export class Terminal {
  count = 0;

  /**
   * `policy` is PowerShell's execution policy: a new Windows PC has
   * Restricted. It also has a console that is not UTF-8, unlike GitHub's.
   */
  constructor(cwd, env, policy) {
    this.typed = mkdtempSync(path.join(tmpdir(), 'bobo-typed-'));
    const [shell, args] = windows
      ? ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', policy, '-Command', POWERSHELL]]
      : [process.platform === 'darwin' ? 'zsh' : 'bash', ['-c', SH]];
    this.shell = start(shell, args, { cwd, env: { ...env, BOBO_TYPED: this.typed } });
  }

  /** Runs one block. Gives what it printed, how it ended, and how long it took and was silent for. */
  async run(text, seconds = 300) {
    const n = String((this.count += 1));
    const from = this.shell.printed.length;
    const began = Date.now();
    let last = began;
    let silent = 0;
    const heard = () => {
      silent = Math.max(silent, Date.now() - last);
      last = Date.now();
    };
    process.stdout.write(covered(`\n> ${text.replaceAll('\n', '\n> ')}\n`));
    this.shell.on('printed', heard);
    writeFileSync(path.join(this.typed, `${n}.new`), `${text}\n`);
    renameSync(path.join(this.typed, `${n}.new`), path.join(this.typed, n));
    try {
      for (;;) {
        const printed = this.shell.printed.slice(from);
        const done = new RegExp(`<<done ${n} (-?\\d+)>>`).exec(printed);
        if (done) {
          // What a program prints to its other stream can arrive a moment later.
          await sleep(200);
          return {
            printed: this.shell.printed.slice(from).replace(done[0], ''),
            code: Number(done[1]),
            seconds: Math.round((Date.now() - began) / 1000),
            silent: Math.round(silent / 1000),
          };
        }
        if (this.shell.exitCode !== null) throw new Error(`the terminal closed during: ${text}`);
        if (Date.now() - began > seconds * 1000) throw new Error(`not done after ${seconds} s: ${text}`);
        await sleep(100);
      }
    } finally {
      this.shell.off('printed', heard);
      process.stdout.write(covered(this.shell.printed.slice(from)));
    }
  }

  close() {
    stop(this.shell);
  }
}
