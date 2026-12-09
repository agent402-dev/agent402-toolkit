import { runFree } from "./free-scenes.js";
import { runMock } from "./mock-scenes.js";
import { runUnit } from "./unit.js";

await runUnit();
await runMock();
await runFree();
console.log("all checks passed");
