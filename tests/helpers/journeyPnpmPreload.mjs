import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// Only the final pnpm call is a stand-in: the workflow runs both Node scripts as written.
const { spawnSync } = childProcess;
childProcess.spawnSync = (command, args, options) => {
  if (command !== "pnpm") return spawnSync(command, args, options);
  appendFileSync(process.env.COMMAND_LOG, `${args.join(" ")}\n`);
  return { status: 0 };
};
syncBuiltinESMExports();
