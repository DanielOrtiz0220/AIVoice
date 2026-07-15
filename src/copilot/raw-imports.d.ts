/**
 * Vite `?raw` imports used by the copilot layer (prompts.ts, fixtureSource.ts).
 * Vite (and Vitest, which shares the pipeline) inlines the file content as a
 * string, byte-identical to the committed file. Node scripts read the same
 * files via fs instead (see scripts/run-prompts.ts).
 */
declare module '*?raw' {
  const content: string;
  export default content;
}

// Plain CSS side-effect imports (Vite handles them; TS just needs the shape).
declare module '*.css';
