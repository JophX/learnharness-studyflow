// One-off (5 Nov): the learner's complaint about the app was filed as a misconception on "opengl pipeline".
// Moves it from data/mind/notes.jsonl to data/mind/feedback.jsonl (backup: notes.jsonl.bak-feedback). Idempotent.
//   node node_modules/tsx/dist/cli.mjs scripts/repair-feedback-note.ts            (live data/)
//   LH_DATA_DIR=<copy of data> node node_modules/tsx/dist/cli.mjs scripts/repair-feedback-note.ts
import { PATHS } from "../config.ts";
import { moveNotesToFeedback } from "../src/store/feedback.ts";

const moved = moveNotesToFeedback(["It's just throwing up concepts without having any connection."]);
console.log(`moved ${moved} note(s) to feedback in ${PATHS.data}`);
