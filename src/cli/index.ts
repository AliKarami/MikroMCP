import { Command, Option } from "commander";
import { spawnSync } from "node:child_process";
import { runServe } from "./serve.js";
import { runDoctor } from "./doctor.js";
import { runInit } from "./init.js";
import { cliAction, runDeviceAdd, runDeviceList, runDeviceRemove } from "./device.js";

declare const __MIKROMCP_VERSION__: string;

export const program = new Command()
  .name("mikromcp")
  .description("MikroTik RouterOS MCP server")
  .version(__MIKROMCP_VERSION__);

program
  .command("serve", { isDefault: true })
  .description("Start the MCP server (default)")
  .action(runServe);

program
  .command("doctor")
  .description("Check config, connectivity, and permissions")
  .action(runDoctor);

program.command("init").description("Interactive setup wizard").action(runInit);

const device = program
  .command("device")
  .description("Add, list or remove RouterOS routers and SwOS switches in routers.yaml");

device
  .command("add")
  .description("Add a device interactively")
  .addOption(
    new Option("-t, --type <type>", "device type (asked when omitted)").choices([
      "routeros",
      "swos",
      "swos-lite",
    ]),
  )
  .action(cliAction(runDeviceAdd));

device.command("list").description("List the configured devices").action(cliAction(runDeviceList));

device
  .command("remove")
  .argument("<id>", "device id")
  .description("Remove a device and, optionally, its credentials from ~/.mikromcp/.env")
  .option("-y, --yes", "do not ask for confirmation")
  .action(cliAction(runDeviceRemove));

program
  .command("update")
  .description("Update mikromcp to the latest version via npm")
  .action(() => {
    const result = spawnSync("npm", ["update", "-g", "mikromcp"], { stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
  });
