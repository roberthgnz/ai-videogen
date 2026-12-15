#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- register tsx before loading the TypeScript CLI */
// Runs from any folder, even under npm link: the checkout's .env, aliases and resources are found by path,
// and file arguments stay relative to the folder the command was called from.
const path = require("node:path");
const root = path.resolve(__dirname, "..");
process.env.TSX_TSCONFIG_PATH ??= path.join(root, "tsconfig.json");
require("@next/env").loadEnvConfig(root);
require("tsx/cjs");
require("./cli/index.ts").main(root);
