import engine from "@bloodstone/engine/engine.wasm";

// Placeholder host. The Alchemy stack and the Wasm binding replace this response.
export default {
  fetch() {
    const { exports } = new WebAssembly.Instance(engine);
    return Response.json({ engineExports: Object.keys(exports) });
  },
};
