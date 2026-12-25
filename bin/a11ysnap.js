#!/usr/bin/env node
import { runCli } from "../src/cli.js";

process.exit(await runCli());
