import engine from "@bloodstone/engine/engine.wasm";

// Proves the built engine can be packaged for a Worker. The staging Worker does not load it yet.
export default {
  fetch() {
    const { exports } = new WebAssembly.Instance(engine);
    return Response.json({ engineExports: Object.keys(exports) });
  },
};
