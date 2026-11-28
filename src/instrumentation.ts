export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { dbReady } = await import("./lib/db");
  const { bots } = await import("./lib/telegram");
  const { startBackupLoop } = await import("./lib/vault");
  try {
    await dbReady();
    await bots();
    startBackupLoop();
    console.log("[vault] ready");
  } catch (e) {
    console.error("[vault] startup failed:", (e as Error)?.message || e);
  }
}
