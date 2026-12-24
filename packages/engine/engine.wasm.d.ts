// Workers import a compiled module, not its exports. Node.js reads the file instead.
declare const engine: WebAssembly.Module;
export default engine;
