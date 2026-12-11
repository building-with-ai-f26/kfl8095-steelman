// A stand-in PDF child for the M4a-2 tests: it prints whether it can see the key.
import process from "node:process";

process.stdout.write(process.env.OPENROUTER_API_KEY ?? "absent");
