// The demo's factory samples are a folder of the bundle, which the kit's worker mounts at /factory as it fetches ui.wasm.
window.editorOptions = {files: {manifest: "samples/manifest.json", mount: "/factory", prefetch: [".*"]}}
