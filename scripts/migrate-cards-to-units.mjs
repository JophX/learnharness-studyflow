// U02b: replay review/cards.json as observations on @concept units (every logged grade kept, due dates from the same scheduler).
// cards.json is not changed; nothing reads it afterwards. Safe to run twice (a card already migrated is skipped).
//   node scripts/migrate-cards-to-units.mjs            uses LH_DATA_DIR, else the app's data folder
// Run it against the real data only at a build moment with the user.
import { register } from "tsx/esm/api";

register();
const { migrateCards } = await import("../src/store/unit-memory.ts");
const { PATHS } = await import("../config.ts");
const out = await migrateCards();
console.log(`${PATHS.data}: ${out.migrated} cards migrated, ${out.skipped} already there`);
