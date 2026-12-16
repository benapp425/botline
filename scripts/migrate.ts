import { bindSenderSecrets } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";

async function main() {
  await migrate();
  // Needs the data key. The server also runs this at start.
  if (process.env.BOTLINE_DATA_KEY) {
    const rebound = await bindSenderSecrets();
    if (rebound) console.log(`Bound ${rebound} sender secrets to their bot ids.`);
  }
  await db().end({ timeout: 5 });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
