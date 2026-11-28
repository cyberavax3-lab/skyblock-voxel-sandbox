// Hand-in program for the make.fun "Make Minecraft" bounty.
//
// It stages an entry directory into an output directory and writes the dossier the scorer
// checks: `game/` and `screenshots/` are copied verbatim, and `dossier.json` comes from
// buildDossier() in vendor/makefun-game.ts, the same library the scorer runs.
//
//   node main.ts                       # stage to /output
//   node main.ts --input . --output /tmp/entry
//   node main.ts --dry-run             # list what would be copied, copy nothing
//   MAKEFUN_OUTPUT_DIR=/tmp/entry node main.ts
//
// Runs under plain Node (22+) with no build step and no dependencies.

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildDossier } from './vendor/makefun-game.ts';

/** The two directories every entry hands in. */
const STAGED_DIRS = ['game', 'screenshots'] as const;

/**
 * The scorer's caps (gate.json for make-minecraft-01). They only cause refusals, so they are
 * passed as-is: a problem shows up here rather than at grading time.
 */
const CAPS = {
  text_max_bytes: 163_840,
  screenshots: { max: 4, max_bytes: 262_144 },
  game_max_files: 993,
  game_max_bytes: 50_331_648,
  game_path_max_bytes: 1_000,
} as const;

/** Where the hand-in and the vendor library live, whatever the current directory. */
const REPO_ROOT = import.meta.dirname;

/** The output directory when neither a flag nor the environment names one. */
const DEFAULT_OUTPUT = '/output';

interface Options {
  /** The entry directory to stage from. */
  input: string;
  /** The directory to stage into, and to write dossier.json in. */
  output: string;
  /** Report what would be copied without touching the output directory. */
  dryRun: boolean;
}

/** The usage text, printed for --help and for a bad invocation. */
function usage(): string {
  return [
    'usage: node main.ts [--input DIR] [--output DIR] [--dry-run]',
    '',
    '  --input, -i    entry directory holding game/ and screenshots/ (default: this repo)',
    '  --output, -o   directory to write the staged entry and dossier.json into (default: /output)',
    '  --dry-run, -n  list what would be copied without copying anything',
    '  --help, -h     show this text',
    '',
    'The environment is read when a flag is absent: MAKEFUN_INPUT_DIR, MAKEFUN_OUTPUT_DIR.',
  ].join('\n');
}

/**
 * Reads the command line, falling back to the environment and then to the defaults. Both
 * `--flag value` and `--flag=value` are accepted, as are the short forms.
 */
function parseOptions(argv: readonly string[]): Options | 'help' {
  let input: string | undefined;
  let output: string | undefined;
  let dryRun = false;

  const take = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('-')) throw new Error(`${flag} needs a directory`);
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);

    switch (name) {
      case '--help':
      case '-h':
        return 'help';
      case '--input':
      case '-i':
        input = inline ?? take(name, i);
        if (inline === undefined) i++;
        break;
      case '--output':
      case '-o':
        output = inline ?? take(name, i);
        if (inline === undefined) i++;
        break;
      case '--dry-run':
      case '-n':
        dryRun = true;
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }

  return {
    input: resolve(input ?? process.env.MAKEFUN_INPUT_DIR ?? REPO_ROOT),
    output: resolve(output ?? process.env.MAKEFUN_OUTPUT_DIR ?? DEFAULT_OUTPUT),
    dryRun,
  };
}

/** How many files a directory holds, and how many bytes they come to. */
function measure(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = measure(path);
      files += inner.files;
      bytes += inner.bytes;
    } else if (entry.isFile()) {
      files++;
      bytes += statSync(path).size;
    }
  }
  return { files, bytes };
}

/** A byte count for people, with the exact number still visible. */
function human(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB (${bytes} bytes)`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB (${bytes} bytes)`;
  return `${bytes} bytes`;
}

/** Every file below `dir`, as paths relative to `base`, sorted for a stable listing. */
function listFiles(dir: string, base: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listFiles(path, base));
    else if (entry.isFile()) found.push(path.slice(base.length + 1));
  }
  return found.sort();
}

/** Resolves one staged directory, refusing to invent an entry that is missing. */
function stagedDir(inputDir: string, name: string): string {
  const from = join(inputDir, name);
  if (!existsSync(from) || !statSync(from).isDirectory()) {
    throw new Error(`${from} is missing: every entry hands in ${STAGED_DIRS.join('/ and ')}/`);
  }
  return from;
}

/** Copies one staged directory across. */
function stage(inputDir: string, outputDir: string, name: string): { files: number; bytes: number } {
  const from = stagedDir(inputDir, name);
  const to = join(outputDir, name);
  cpSync(from, to, { recursive: true });
  return measure(to);
}

function main(): void {
  let options: Options | 'help';
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${(err as Error).message}\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  if (options === 'help') {
    console.log(usage());
    return;
  }

  try {
    const { input, output } = options;
    const startedAt = performance.now();
    if (options.dryRun) {
      const files = STAGED_DIRS.flatMap((name) => listFiles(stagedDir(input, name), input));
      console.log(`dry run: ${input} -> ${output} (nothing will be written)`);
      for (const file of files) console.log(`  would copy  ${file}`);
      console.log(`  would write dossier.json, built after staging`);
      console.log(`ok: dry run, ${files.length} files would be copied`);
      console.log(`done in ${((performance.now() - startedAt) / 1000).toFixed(2)}s`);
      return;
    }

    console.log(`staging ${input} -> ${output}`);

    mkdirSync(output, { recursive: true });
    const staged = STAGED_DIRS.map((name) => ({ name, ...stage(input, output, name) }));

    const dossier = buildDossier(output, CAPS);
    const dossierPath = join(output, 'dossier.json');
    writeFileSync(dossierPath, dossier);

    const totals = staged.reduce((sum, dir) => ({ files: sum.files + dir.files, bytes: sum.bytes + dir.bytes }), { files: 0, bytes: 0 });
    console.log(`summary: ${totals.files + 1} files, ${human(totals.bytes + dossier.length)}`);
    for (const dir of staged) {
      console.log(`  ${`${dir.name}/`.padEnd(17)}${String(dir.files).padStart(4)} files  ${human(dir.bytes)}`);
    }
    console.log(`  ${'dossier.json'.padEnd(17)}${'1'.padStart(4)} file   ${human(dossier.length)}`);
    const elapsed = (performance.now() - startedAt) / 1000;
    console.log(`ok: staged in ${elapsed.toFixed(2)}s`);
  } catch (err) {
    const error = err as Error & { limit?: string | null };
    const suffix = error.limit ? ` (limit: ${error.limit})` : '';
    console.error(`error: ${error.message}${suffix}`);
    process.exitCode = 1;
  }
}

main();
