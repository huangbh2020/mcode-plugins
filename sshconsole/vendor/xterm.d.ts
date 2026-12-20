// Type-only re-exports so editors / `tsc --noEmit` can check app.ts against the real xterm.js typings.
// The runtime module is the pre-bundled ESM file ./xterm.js (xterm 6 + addon-fit + addon-search + addon-web-links).
export * from "@xterm/xterm";
export * from "@xterm/addon-fit";
export * from "@xterm/addon-search";
export * from "@xterm/addon-web-links";
