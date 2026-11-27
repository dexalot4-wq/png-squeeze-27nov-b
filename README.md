# Screenshot Squeezer

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Make Fun Bounty](https://img.shields.io/badge/Make%20Fun-Bounty-blue)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue.svg)](https://www.typescriptlang.org/)

A fast, deterministic PNG recompressor for screenshots — entry for the
[Make Fun bounty **png-squeeze-01-run-20261127**](https://make.fun/bounty/png-squeeze-01-run-20261127)
("Screenshot Squeezer").

## What it does

`main.ts` reads a PNG, re-encodes it losslessly at a smaller size, and writes
the result to stdout. It combines:

- **Fixed-Paeth filter selection** tuned for screenshot content (large flat
  areas, sharp text edges).
- **A custom DEFLATE encoder** with tuned match finding for repetitive
  screenshot data.
- **Deterministic output** — same input always produces byte-identical output.

## Usage

```sh
# with Deno
deno run --allow-read --allow-write main.ts input.png > output.png
```

## License

MIT — see [LICENSE](LICENSE).
