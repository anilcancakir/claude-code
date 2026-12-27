import { Command } from "commander";
import { registerReplaceCommands } from "./replace.ts";

// Entry of the small replace.js bundle behind bin/ac-replace; `ac replace` in the full CLI is the same command.
const program = new Command();
program.name("ac");
registerReplaceCommands(program);

await program.parseAsync(process.argv);
