---
packages:
  bash-gate: patch
---

### Build tools writing and loading outside the project

`tsc a.ts` with no `--outDir` emits beside what the file imports, wherever it is; `bun build`'s `--entry-naming`,
`--chunk-naming` and `--asset-naming` may lead out of the output directory, and `--asset` reads a file; ESLint's
`-o=x` is `-o x` (optionator drops the `=`), and `--print-config FILE` and prettier's `--file-info FILE` load the
configuration beside that file. gcc's `COMPILER_PATH`, `GCC_EXEC_PREFIX`, `LIBRARY_PATH` and include paths, bun's
`BUN_RUNTIME_TRANSPILER_CACHE_PATH` and Node's `NODE_COMPILE_CACHE`, `NODE_V8_COVERAGE` and `NODE_REDIRECT_WARNINGS` are
sensitive.
