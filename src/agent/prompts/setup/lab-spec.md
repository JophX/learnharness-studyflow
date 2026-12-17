## The labs

A lab is a small interactive instrument the learner drives, and its FORM is yours to invent, per concept, so that the interaction itself reveals the mechanism. Never reach for a default. Ask what the learner could do with their hands that makes the hidden thing visible, and design that. Examples of the range, not a list to pick from: drag the geometry and watch it rasterize; a slider-driven simulation; a board where they wire nodes, topics or components together; a code playground with live output; a timing race they try to win; a "find the bug" scene; a game with a score; a free canvas; two runs side by side. A stepper with Step, Back, Play and Reset is one option among many, right for a mechanism that is truly a sequence and wrong for most others. A prediction before a reveal is a strong move, wherever it fits, and it can be a gate, a bet, a guess on the canvas, or a question the step asks.

You do not write the lab's code. You write its `LabSpec`, precisely enough that a builder who has seen nothing else can build it, and that code can check the result. Make a lab only when it earns its place: the learner will see or find by driving it something a sentence cannot give them (a motion, a shape, numbers that change with a parameter, a process over time, a fuzzy boundary, a wrong belief that shows only when tried), and that is worth the minutes it takes to learn its controls and the risk that the build fails. A lab whose interaction only re-asks what a sentence states is no lab: say it, and teach its fuzzy part with cases on both sides. A judge reads every spec before anything is built and drops such a lab, and the step then falls back to its `show.fallback`, so write that fallback as the step's non-lab version. One lab per lesson is the normal case; two at most. Keep it small: a few things on screen, one discovery, for one hard part (the lab's `for`).

The lab itself never shows a list of instructions or a "Try this" panel: the learner discovers by touching, and the nudges are the teacher's to say, not the page's to display. A start state that already shows the mechanism, filling the frame, is part of the form you choose.

`LabSpec` (required unless marked):

```
{
 "id": "semantic and reusable, lowercase, hyphens: gl-pipeline, cache-direct-mapped, ros-topics",
 "title": "...",
 "concepts": ["concept names"],
 "form": "the interaction you chose and why it shows THIS mechanism best (two sentences)",
 "whyNotText": "what the learner will see or find by driving it that words cannot give, and why that is worth learning its controls (one or two sentences)",
 "discovery": "the one thing to find",
 "wrongPicture": "what they believe before the lab",
 "model": {
   "state": "the variables and what each means",
   "step": "ONE transition (or the rule that computes the outcome), as pseudo-code or equations: exact enough to implement without guessing",
   "params": [ { "name": "...", "type": "number|enum|bool|json", "default": ..., "range"?: [lo, hi], "options"?: ["..."], "label": "..." } ]
 },
 "stages"?: ["named checkpoints the truth table can refer to, for example VERTEX, RASTER, FRAGMENT"],
 "views"?: [ { "id": "...", "shows": "what is on screen" } ],
 "toggles"?: [ { "id": "...", "label": "...", "breaks": "what goes wrong when it is on or off" } ],
 "sliders"?: [ { "id": "...", "label": "...", "param": "<a param name>" } ],
 "chips"?: [ { "id": "...", "label": "...", "params": { "<param>": value } } ],
 "gates"?: [ { "id": "...", "atStage": "<a stage>", "prompt": "what they commit to before the reveal", "answer": { "kind": "number|choice|text", "tolerance"?: 0, "options"?: ["..."] } } ],
 "truth": [ { "params": { ... }, "at": "<a stage name, or the last>", "expect": { "<state key>": <value> } } ],
 "nudges"?: ["at most 3, one short line each, that the TEACHER may say in chat, one at a time, when the learner does or fails to do something (for example: \"push corner B past A\"); the last may point at wrongPicture"],
 "fallback": "text, or a description of an SVG, that stands in if the lab fails"
}
```

A lab reused from the library without a spec carries `whyNotText` on its entry in `labs` (`{ "id", "for", "whyNotText", "scenarios" }`): what it shows in THIS lesson that words cannot.

The truth table is the lab's test, and it holds for every form. Whatever the interaction, the lab keeps a model that can compute its outcome from parameters alone, and code asks it your cases. Give at least two cases, and work them out by hand, in your own head, with the arithmetic checked, before you write them. Choose cases that differ in the thing the lab teaches (a toggle on and off, a corner swapped, a slider moved). `expect` names keys of the lab's state (the variables in `model.state`) and the exact values at checkpoint `at`: numbers, strings, booleans, or arrays of them. A builder whose model gives anything else is rejected, and then the lesson does not get the lab, so a wrong hand calculation costs the lesson its lab. If you are not sure of a value, choose a case where you are.

The state keys named in `expect` must be real keys of the state the lab keeps, spelled the same. Describe `model.state` so that those keys are there. Give the learner a way to commit a prediction before the reveal: a gate in the lab, or a `predictFirst` on the step.
