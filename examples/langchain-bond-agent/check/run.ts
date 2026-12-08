import { runMock } from "./mock-scenes.js";
import { runUnit } from "./unit.js";

await runUnit();
await runMock();
console.log("all checks passed");
