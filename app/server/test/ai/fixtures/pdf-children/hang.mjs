// A stand-in PDF child for the M4a-2 tests: it never exits, so the parent must kill it.
import { setInterval } from "node:timers";

setInterval(() => {}, 1000);
