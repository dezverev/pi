#!/usr/bin/env node
import { setupCli } from "./cli/setup.ts";
import { isTransportSummaryCommand } from "./cli/transport-summary.ts";
import { main } from "./main.ts";

const args = process.argv.slice(2);
// A local report must not initialize the HTTP dispatcher or parse proxy credentials.
if (!isTransportSummaryCommand(args)) setupCli();
main(args);
