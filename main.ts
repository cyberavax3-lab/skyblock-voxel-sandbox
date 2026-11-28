// The make-minecraft-01 hand-in for Skyfall Blocks (Node 22, standard library only): the game is
// this repository's game/ folder, one self-contained index.html of plain WebGL2 with no library and
// no network request, and this program hands it in. It copies game/ and screenshots/ from beside
// this file to /output and writes /output/dossier.json, the summary the judge reads, with the
// vendored make.fun library.
//
// Serve it locally with `python3 -m http.server 8080 --directory game` and open
// http://localhost:8080. Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// Options (each overrides its environment variable):
//   --input <dir>    the entry folder holding game/ and screenshots/   (MAKEFUN_INPUT_DIR; default: this file's folder)
//   --output <dir>   where game/, screenshots/ and dossier.json go     (MAKEFUN_OUTPUT_DIR; default: /output)
//   -h, --help       print this help

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const USAGE = `usage: node main.ts [--input <dir>] [--output <dir>]

  --input <dir>    the entry folder holding game/ and screenshots/ (MAKEFUN_INPUT_DIR;
                   default: the folder of this file)
  --output <dir>   where game/, screenshots/ and dossier.json are written
                   (MAKEFUN_OUTPUT_DIR; default: /output)
  -h, --help       show this help and exit`;

interface Options {
  input: string;
  output: string;
  help: boolean;
}

/** Reads `--input` and `--output` (space or `=` form), falling back to the environment. */
function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv): Options {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const flags = new Map<string, string>();
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    const name = arg === '--input' || arg === '--output' ? arg : arg.startsWith('--input=') || arg.startsWith('--output=') ? arg.slice(0, arg.indexOf('=')) : null;
    if (name === null) {
      throw new Error(`unknown argument "${arg}" (try --help)`);
    }
    let value: string | undefined;
    if (arg.includes('=')) {
      value = arg.slice(arg.indexOf('=') + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new Error(`${name} needs a directory (try --help)`);
      }
      i++;
    }
    if (value === '') throw new Error(`${name} needs a directory, not an empty value`);
    if (flags.has(name)) throw new Error(`${name} was given twice`);
    flags.set(name, value);
  }
  return {
    input: resolve(flags.get('--input') ?? env.MAKEFUN_INPUT_DIR ?? here),
    output: resolve(flags.get('--output') ?? env.MAKEFUN_OUTPUT_DIR ?? '/output'),
    help,
  };
}

/** How many regular files `dir` holds, recursively (links and special files are not copied as files). */
function countFiles(dir: string): number {
  let n = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) n++;
  }
  return n;
}

/** Fails unless `dir` exists and is a directory, naming both the path and why it is wrong. */
function requireDir(dir: string, what: string): void {
  let stat;
  try {
    stat = statSync(dir);
  } catch {
    throw new Error(`${what} not found: ${dir}`);
  }
  if (!stat.isDirectory()) throw new Error(`${what} is not a directory: ${dir}`);
}

function main(argv: readonly string[], env: NodeJS.ProcessEnv): void {
  const options = parseArgs(argv, env);
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const gameSrc = join(options.input, 'game');
  requireDir(options.input, 'input folder');
  requireDir(gameSrc, 'game folder');
  const shotsSrc = join(options.input, 'screenshots');
  const hasShots = existsSync(shotsSrc);
  if (hasShots) requireDir(shotsSrc, 'screenshots folder');

  const out = options.output;
  mkdirSync(out, { recursive: true });

  const gameFiles = countFiles(gameSrc);
  cpSync(gameSrc, join(out, 'game'), { recursive: true });
  mkdirSync(join(out, 'screenshots'), { recursive: true });
  let shotFiles = 0;
  if (hasShots) {
    shotFiles = countFiles(shotsSrc);
    cpSync(shotsSrc, join(out, 'screenshots'), { recursive: true });
  }

  // The scorer's own caps (reference/gate.json): only text_max_bytes shapes the bytes; the others refuse an entry the
  // scorer would refuse (more than 4 screenshots or one over 256 KiB; more than 993 files in game/ or 48 MiB of game
  // files, in all, or a path under game/ over 1000 bytes: game/ counts beside /output's own 1000-entry cap, its
  // screenshots/ and dossier.json).
  const dossier = buildDossier(out, {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993,
    game_max_bytes: 50331648,
    game_path_max_bytes: 1000,
  });
  writeFileSync(join(out, 'dossier.json'), dossier);

  console.log(`input:  ${options.input}`);
  console.log(`output: ${out}`);
  console.log(`copied: ${gameFiles} game files, ${shotFiles} screenshot files`);
  console.log(`wrote:  dossier.json (${dossier.length} bytes)`);
}

try {
  main(process.argv.slice(2), process.env);
} catch (err) {
  console.error(`main.ts: ${(err as Error).message}`);
  process.exitCode = 1;
}
