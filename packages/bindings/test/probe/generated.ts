// Generated from a built module. Do not edit: run `pnpm --filter @bloodstone/bindings run generate`.
import type { Signatures } from "../../src/binding.ts";

export const signatures = {
  "probe_refuse": {
    "returns": "columns",
    "parameters": {
      "status": "u32",
      "written": "mut [f64]"
    }
  },
  "probe_repeat": {
    "returns": "bytes",
    "parameters": {
      "count": "u32",
      "result": "mut [u32]"
    }
  },
  "probe_reply": {
    "returns": "bytes",
    "parameters": {
      "input": "[u8]",
      "result": "mut [u32]"
    }
  },
  "probe_trap": {
    "returns": "columns",
    "parameters": {
      "input": "[u8]",
      "written": "mut [u8]"
    }
  }
} as const satisfies Signatures;
