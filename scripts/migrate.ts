import { redactSecrets, startupErrorMessage } from "../lib/server/errors";
import { bindSenderSecrets } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";

async function main() {
  if (!process.env["DATABASE_URL"]?.trim()) {
    console.log("migrate: DATABASE_URL is unset, skipping.");
    return;
  }
  await migrate();
  // Needs the data key. The server also runs this at start.
  if (process.env.BOTLINE_DATA_KEY) {
    const rebound = await bindSenderSecrets();
    if (rebound) console.log(`Bound ${rebound} sender secrets to their bot ids.`);
  }
  await db().end({ timeout: 5 });
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? redactSecrets(error.message) : "";
  console.error(detail && detail !== startupErrorMessage(error) ? `${startupErrorMessage(error)} ${detail}` : startupErrorMessage(error));
  process.exit(1);
});
