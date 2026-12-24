declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

declare module "workerd" {
  /** The path of the binary for this computer. */
  const path: string;
  export default path;
}
