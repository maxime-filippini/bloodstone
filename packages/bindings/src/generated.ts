// Generated from a built module. Do not edit: run `pnpm --filter @bloodstone/bindings run generate`.
import type { Signatures } from "./binding.ts";

export const signatures = {
  "backtest_kupiec": {
    "returns": "columns",
    "parameters": {
      "days": "[i32]",
      "returns": "[f64]",
      "present": "[u8]",
      "quantiles": "[f64]",
      "reasons": "[u8]",
      "confidence": "f64",
      "small_sample_below": "u32",
      "outcomes": "mut [u8]",
      "counts": "mut [u32]",
      "statistics": "mut [f64]",
      "bounds": "mut [i32]"
    }
  },
  "forecast_gaussian_ewma": {
    "returns": "columns",
    "parameters": {
      "days": "[i32]",
      "returns": "[f64]",
      "present": "[u8]",
      "confidence": "f64",
      "mean": "f64",
      "decay": "f64",
      "backcast": "u32",
      "quantiles": "mut [f64]",
      "reasons": "mut [u8]"
    }
  },
  "forecast_historical": {
    "returns": "columns",
    "parameters": {
      "days": "[i32]",
      "returns": "[f64]",
      "present": "[u8]",
      "confidence": "f64",
      "window": "u32",
      "quantiles": "mut [f64]",
      "reasons": "mut [u8]"
    }
  },
  "is_calendar_date": {
    "returns": "value",
    "parameters": {
      "year": "u32",
      "month": "u32",
      "day": "u32"
    }
  }
} as const satisfies Signatures;
