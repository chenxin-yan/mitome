/**
 * The command line of a Configuration: `cli(config, hosts)` is the program whose subcommands are
 * `auth`, `providers` and each Host mounted under its key, such as `run(config)`, which runs the
 * Configuration's Agent once.
 *
 * @module @mitome/cli
 */
export { type CommandLineHost, cli } from "./cli.js";
export { run } from "./run.js";
